import { afterEach, expect, test } from "bun:test";
import { systemText } from "@agenteschat/providers";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let server: TestServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

test("DM context commands preserve the timeline and change what the next turn reads", async () => {
  const calls: string[] = [];
  const summaryInputs: string[] = [];
  let failSummary = false;
  const summary = "Checkpoint: finish the blue prototype, then prepare a demo.";
  const t = await createTestServer({
    reply(request) {
      const system = systemText(request.system);
      if (system.includes("conversation checkpoint")) {
        summaryInputs.push(JSON.stringify(request.messages));
        return { chunks: [failSummary ? " " : summary] };
      }
      if (JSON.stringify(request.messages).includes("marker")) {
        calls.push(`${system}\n${JSON.stringify(request.messages)}`);
      }
      return { chunks: ["Acknowledged."] };
    },
  });
  server = t;
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}`;
  const dm = (await (await owner(`${base}/dms`, { json: { agentId } })).json()) as { channelId: string };
  const chat = `${base}/channels/${dm.channelId}`;
  const send = async (body: string) => {
    expect((await owner(`${chat}/messages`, { json: { body } })).status).toBe(201);
    await t.drain();
  };
  const command = (action: "compact" | "clear") => owner(`${chat}/context`, { json: { action } });
  const history = async () =>
    ((await (await owner(`${chat}/messages`)).json()) as { messages: { body: string }[] }).messages.map((m) => m.body);

  await send("older-marker: build a blue prototype");
  const before = await history();
  expect((await command("compact")).status).toBe(204);
  expect(await history()).toEqual(before);
  await send("next-marker: what comes next?");
  expect(calls.at(-1)).toContain(summary);
  expect(calls.at(-1)).not.toContain("older-marker");

  failSummary = true;
  expect((await command("compact")).status).toBe(400);
  expect(summaryInputs.at(-1)).toContain(summary);
  expect(summaryInputs.at(-1)).toContain("next-marker");
  expect(summaryInputs.at(-1)).not.toContain("older-marker");
  await send("retry-marker: is the previous context still here?");
  expect(calls.at(-1)).toContain(summary);
  expect(calls.at(-1)).toContain("next-marker");
  failSummary = false;
  expect((await command("compact")).status).toBe(204);
  expect(summaryInputs.at(-1)).toContain("retry-marker");

  const member = await joinByInvitation(t, owner, orgId, "other@example.com");
  expect((await member(`${chat}/context`, { json: { action: "clear" } })).status).toBe(404);
  const latestBeforeClear = await history();
  expect((await command("clear")).status).toBe(204);
  expect(await history()).toEqual(latestBeforeClear);
  await send("fresh-marker: hello again");
  expect(calls.at(-1)).toContain("fresh-marker");
  expect(calls.at(-1)).not.toContain("older-marker");
  expect(calls.at(-1)).not.toContain("next-marker");
  expect(calls.at(-1)).not.toContain("retry-marker");
  expect(calls.at(-1)).not.toContain(summary);
  expect(await history()).toEqual(
    expect.arrayContaining(["older-marker: build a blue prototype", "next-marker: what comes next?"]),
  );
}, 30_000);
