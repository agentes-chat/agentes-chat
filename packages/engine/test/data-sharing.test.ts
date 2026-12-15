import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { addChannelMember, createToolGateway, insertMessage, listMessages } from "../src";
import { ensurePersonalAudience, lockAudience } from "../src/personal-agents/reach";
import { manageSharing, sharingDestination } from "../src/personal-agents/sharing";
import { decideSharing, deliverSharing, pendingSharing } from "../src/personal-agents/sharing-delivery";

import { addMember, type Fixture, makePersonal, setup } from "./fixtures";

let f: Fixture;
let closed = true;
afterEach(async () => {
  if (!closed) await f.close();
  closed = true;
});
async function create(mode: "private" | "trusted" | "anywhere" | "ask", failed = false) {
  f = await setup();
  closed = false;
  const { db, agent, org, owner, general } = f;
  const orgId = org.id,
    agentId = agent.id,
    channelId = general.id;
  const reader = await addMember(db, org.id, "member", "Reader");
  await addChannelMember(db, owner.id, orgId, channelId, { userId: reader.id });
  await makePersonal(db, agentId, owner.id);
  if (mode !== "private")
    await manageSharing(db, undefined, owner.id, { orgId, agentId }, "policy", {
      policy: { mode, channelIds: mode === "trusted" ? [channelId] : [] },
      overrides: {},
      revision: 0,
    });
  const trigger = await insertMessage(db, {
    orgId,
    channelId,
    author: { type: "person", userId: owner.id },
    body: `@${agent.handle} report`,
  });
  const [run] = await db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId,
      channelId,
      triggerMessageId: trigger.id,
      threadRootId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error();
  await ensurePersonalAudience(db, run);
  const gateway = createToolGateway({
    sources: [
      {
        name: "sandbox",
        tools: async () => [
          {
            name: "read_file",
            scope: "",
            description: "Read a workspace file",
            inputSchema: { type: "object", properties: { path: { type: "string" } } },
            execute: async () =>
              failed
                ? { isError: true, content: "dangerous path", data: { hidden: "private detail" } }
                : { content: "my answer" },
          },
        ],
      },
    ],
  });
  const ctx = { db, orgId, agentId, channelId, runId: run.id, threadRootId: trigger.id, triggerMessageId: trigger.id };
  const response = await gateway.invoke(ctx, { toolUseId: "tu_read", name: "read_file", input: { path: "notes.md" } });
  if (response.type !== "result") throw new Error("missing result");
  if (failed) {
    expect(JSON.stringify(response.output)).not.toContain("dangerous path");
    expect(JSON.stringify(response.output)).not.toContain("private detail");
  } else expect(JSON.stringify(response.output)).toContain("my answer");
  const settings = await manageSharing(db, gateway, owner.id, { orgId, agentId }, "get", {});
  expect(settings.sources.map((s) => s.id)).toContain("code:sandbox:read_file");
  const send = () =>
    db.transaction(async (tx) => {
      await lockAudience(tx, orgId);
      return deliverSharing(tx, run, trigger.id, "my answer");
    });
  return { db, orgId, agentId, runId: run.id, owner: owner.id, reader: reader.id, send, channelId };
}
test("defaults to a DM with a neutral notice", async () => {
  const { db, send, channelId, runId, reader } = await create("private");
  const notice = await send();
  expect((await send())?.id).toBe(notice?.id);
  expect(notice?.channelId).toBe(channelId);
  expect(notice?.body).not.toContain("my answer");
  const replies = await db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, f.agent.id));
  expect(replies).toHaveLength(2);
  const dm = replies.find((r) => r.channelId !== channelId);
  if (!dm) throw new Error();
  expect(dm.meta.producerRunIds).toEqual([runId]);
  expect(replies.find((r) => r.channelId === channelId)?.meta.producerRunIds).toBeUndefined();
  expect(JSON.stringify(await listMessages(db, reader, f.org.id, channelId, { includeReplies: true }))).not.toContain(
    "my answer",
  );
  expect(JSON.stringify(await listMessages(db, f.owner.id, f.org.id, dm.channelId))).toContain("my answer");
});
test("asks the owner only and delivers once", async () => {
  const { db, orgId, send, owner, reader } = await create("ask");
  await send();
  expect(await pendingSharing(db, orgId, reader)).toEqual([]);
  const [preview] = await pendingSharing(db, orgId, owner);
  expect(preview?.content).toBe("my answer");
  if (!preview) throw new Error();
  expect(preview.audience.length).toBeGreaterThan(1);
  await expect(decideSharing(db, orgId, reader, preview.id, "share")).rejects.toThrow();
  const share = () => decideSharing(db, orgId, owner, preview.id, "share");
  expect(await share()).toEqual({ status: "shared" });
  await share();
  expect(await db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, f.agent.id))).toHaveLength(2);
});
test.each(["trusted", "anywhere"] as const)("shares on %s", async (mode) => {
  const { send, channelId, reader, runId } = await create(mode);
  const reply = await send();
  expect(reply?.channelId).toBe(channelId);
  if (!reply) throw new Error("Missing shared response");
  const [stored] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, reply.id));
  expect(stored?.meta.producerRunIds).toEqual([runId]);
  expect(JSON.stringify(await listMessages(f.db, reader, f.org.id, channelId, { includeReplies: true }))).toContain(
    "my answer",
  );
});
test("most restrictive source or admin wins", () => {
  const policy = { mode: "anywhere" as const, channelIds: [] };
  const ask = { mode: "ask" as const, channelIds: [] };
  const trusted = { mode: "trusted" as const, channelIds: ["one"] };
  const overrides = { code: ask, mcp: trusted };
  const paths = [
    ["code", "file"],
    ["mcp", "tool"],
  ];
  expect(sharingDestination({ policy, overrides, limit: null }, paths, "one")).toBe("ask");
  expect(sharingDestination({ policy, overrides, limit: null }, paths, "two")).toBe("private");
  expect(sharingDestination({ policy, overrides, limit: { ...trusted, channelIds: ["two"] } }, paths, "one")).toBe(
    "private",
  );
});
test("cancellation is final and scrubs the preview", async () => {
  const { db, orgId, send, owner } = await create("ask");
  await send();
  const [preview] = await pendingSharing(db, orgId, owner);
  if (!preview) throw new Error();
  await decideSharing(db, orgId, owner, preview.id, "cancel");
  expect(await decideSharing(db, orgId, owner, preview.id, "share")).toEqual({ status: "cancelled" });
  expect((await db.select().from(schema.sharingDecisions))[0]?.content).toBeNull();
});
test("revoking trust during a run redirects the answer to its owner", async () => {
  const { db, orgId, agentId, send, owner, reader } = await create("anywhere");
  const revoke = (actor: string) =>
    manageSharing(db, undefined, actor, { orgId, agentId }, "policy", {
      revision: 1,
      policy: { mode: "private", channelIds: [] },
      overrides: {},
    });
  await expect(revoke(reader)).rejects.toThrow();
  await revoke(owner);
  await send();
  expect((await db.select().from(schema.sharingDecisions))[0]?.status).toBe("dm");
});
test("a failed read_file discards all provider output without narrowing the next reply", async () => {
  const { db, send } = await create("private", true);
  expect(await send()).toBeNull();
  expect((await db.select().from(schema.agentRuns))[0]?.personalAudience?.length).toBeGreaterThan(1);
});
test("a new reader while approval is outstanding invalidates the preview", async () => {
  const { db, orgId, send, owner, channelId } = await create("ask");
  await send();
  const [preview] = await pendingSharing(db, orgId, owner);
  if (!preview) throw new Error();
  const person = await addMember(db, orgId, "member", "Newcomer");
  await addChannelMember(db, owner, orgId, channelId, { userId: person.id });
  expect((await decideSharing(db, orgId, owner, preview.id, "share")).status).toBe("dm");
  expect(JSON.stringify(await listMessages(db, person.id, orgId, channelId, { includeReplies: true }))).not.toContain(
    "my answer",
  );
});
