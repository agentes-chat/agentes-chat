import { afterEach, expect, test } from "bun:test";
import { asc, eq, schema } from "@agenteschat/db";
import { textOf } from "@agenteschat/providers";
import type { FakeReply } from "@agenteschat/providers/testing";
import {
  answerSecretItem,
  createVaultItem,
  createVaultToolSource,
  drainOutbox,
  postPersonMessage,
  recordVaultUse,
  savedForSecretRequest,
  shareSavedWithRequest,
  type ToolSource,
  type VaultDeps,
} from "../src";
import { requestSecretTool } from "../src/secret-request-tool";
import { openItemValue } from "../src/vault/seal";
import { type Fixture, setup } from "./fixtures";

/** A key given on a card is tried before the agent answers, and its card says how that went (ADR 0144). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const GOOD = "example-key-that-works-0001";

/** An agent with the Vault, `request_secret` and one made-up service that takes only the value `GOOD`. */
async function start(reply: (call: number) => FakeReply) {
  const vault = { sources: {} } as unknown as VaultDeps;
  const service: ToolSource = {
    name: "service",
    tools: async () => [
      requestSecretTool({
        scope: "",
        browserOnly: false,
        onComputer: () => Promise.reject(new Error("no computer here")),
      }),
      {
        name: "read_errors",
        description: "Reads the errors of a made-up tracker.",
        scope: "",
        inputSchema: { type: "object" },
        execute: async (input, ctx) => {
          const items = await f.db.select().from(schema.vaultItems);
          const item = items.find((i) => i.keyName === input.key);
          if (!item?.agentIds.includes(ctx.agentId)) return { content: "not shared with you", isError: true };
          await recordVaultUse(vault, ctx, item.id, { action: "key" });
          return { content: (await openItemValue(vault, item)) === GOOD ? "200: 4 errors" : "401: invalid key" };
        },
      },
    ],
  };
  f = await setup({ toolSources: [createVaultToolSource(vault), service], reply: (_request, call) => reply(call) });
  Object.assign(vault, { db: f.db, keyWrapper: f.keyWrapper, keyWrappers: [f.keyWrapper], pubsub: f.pubsub });
  const key = (keyName: string, secret: string) =>
    createVaultItem(vault, f.owner.id, f.org.id, {
      kind: "key",
      scope: "personal",
      title: keyName,
      keyName,
      secret,
      access: { everyone: false, roleIds: [], userIds: [], allAgents: false, agentIds: [] },
    });
  return { vault, key };
}

const agentMessages = async () =>
  (await f.db.select().from(schema.messages).orderBy(asc(schema.messages.createdAt))).filter(
    (m) => m.authorType === "agent",
  );
const ask = (body: string) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
const call = (name: string, input: Record<string, unknown>): FakeReply => ({ chunks: [], toolUses: [{ name, input }] });
const requests = () => f.db.select().from(schema.secretRequests).orderBy(asc(schema.secretRequests.createdAt));
const cards = async () => (await agentMessages()).filter((m) => m.meta.secretRequest);
const NAMES = ["TRACKER_URL", "TRACKER_TOKEN", "TRACKER_PROJECT"];

test("three saved keys are one press; the refused one opens its field again on the same card, then it says it worked", async () => {
  const v = await start(
    (n) =>
      [
        call("request_secret", {
          purpose: "To read the errors",
          items: NAMES.map((name) => ({ name, kind: "key", purpose: "The tracker" })),
        }),
        // It would answer that they arrived: held until it uses them.
        { chunks: ["The three keys arrived."] },
        call("read_errors", { key: "TRACKER_URL" }),
        call("read_errors", { key: "TRACKER_PROJECT" }),
        call("read_errors", { key: "TRACKER_TOKEN" }),
        call("request_secret", { worked: ["TRACKER_URL", "TRACKER_PROJECT"] }),
        call("request_secret", { name: "TRACKER_TOKEN", purpose: "The tracker answered that the key is invalid" }),
        call("read_errors", { key: "TRACKER_TOKEN" }),
        call("request_secret", { worked: ["TRACKER_TOKEN"] }),
        { chunks: ["The tracker has 4 errors."] },
      ][n - 1] ?? { chunks: ["extra"] },
  );
  for (const name of NAMES) await v.key(name, name === "TRACKER_TOKEN" ? "example-old-key-0002" : GOOD);
  await ask("@dev what is failing?");
  await drainOutbox(f.db, f.handlers);

  const [first] = await requests();
  if (!first) throw new Error("no request");
  const saved = await savedForSecretRequest(f.db, f.owner.id, f.org.id, first.id);
  expect(saved.map((s) => [s.index, s.team])).toEqual([
    [0, false],
    [1, false],
    [2, false],
  ]);
  const share = (ids: string[]) => shareSavedWithRequest(v.vault, f.owner.id, f.org.id, first.id, ids);
  // One that isn't offered: none of the others is shared either.
  await expect(share([...saved.map((s) => s.id), crypto.randomUUID()])).rejects.toMatchObject({
    name: "NotFoundError",
  });
  expect((await f.db.select().from(schema.vaultItems)).flatMap((i) => i.agentIds)).toEqual([]);
  const given = await share(saved.map((s) => s.id));
  expect(given).toMatchObject({ status: "delivered", trial: "testing" });
  expect(given.items?.map((i) => i.state)).toEqual(["saved", "saved", "saved"]);
  expect((await f.db.select().from(schema.vaultItems)).map((i) => i.agentIds)).toEqual(NAMES.map(() => [f.agent.id]));

  await drainOutbox(f.db, f.handlers);
  // "They arrived" went to nobody: it was sent back to use them.
  const told = f.provider.calls[2]?.request.messages.filter((m) => m.role === "user").at(-1);
  expect(told && textOf(told.content)).toContain("Not posted: a person gave you TRACKER_URL");
  expect((await agentMessages()).map((m) => m.body)).not.toContain("The three keys arrived.");

  // The same card, open again on the one that was refused, the others as they were given.
  const [, second] = await requests();
  const [card, ...more] = await cards();
  expect(more).toEqual([]);
  expect(second?.messageId).toBe(card?.id);
  expect(card?.meta.secretRequest).toMatchObject({
    id: second?.id,
    status: "pending",
    trial: "refused",
    items: [
      { state: "saved", trial: "worked" },
      { state: null, trial: "refused", purpose: "The tracker answered that the key is invalid" },
      { state: "saved", trial: "worked" },
    ],
  });

  await answerSecretItem(v.vault, f.owner.id, f.org.id, second?.id ?? "", 1, { value: GOOD });
  await drainOutbox(f.db, f.handlers);
  expect((await cards())[0]?.meta.secretRequest).toMatchObject({ status: "delivered", trial: "worked" });
  expect((await agentMessages()).at(-1)?.body).toBe("The tracker has 4 errors.");
});

const again = call("request_secret", { name: "TRACKER_TOKEN", purpose: "The tracker refused it" });

test.each([
  ["said by the agent", call("request_secret", { refused: ["TRACKER_TOKEN"] })],
  ["asked a third time", again],
])("refused twice, %s: no new card, and the one there says it didn't work", async (_, final) => {
  const v = await start(
    (n) =>
      [
        call("request_secret", {
          purpose: "To read the errors",
          items: ["TRACKER_TOKEN", "OTHER_KEY"].map((name) => ({ name, kind: "key", purpose: "The tracker" })),
        }),
        // Said before any use: refused, so a card never says it worked on the agent's word alone.
        call("request_secret", { worked: ["TRACKER_TOKEN"] }),
        call("read_errors", { key: "TRACKER_TOKEN" }),
        again,
        call("read_errors", { key: "TRACKER_TOKEN" }),
        final,
        { chunks: ["The tracker refuses this key."] },
      ][n - 1] ?? { chunks: ["extra"] },
  );
  await ask("@dev what is failing?");
  await drainOutbox(f.db, f.handlers);
  const answer = (id = "", index: number, input: { value: string } | { skip: true }) =>
    answerSecretItem(v.vault, f.owner.id, f.org.id, id, index, input);
  const [first] = await requests();
  await answer(first?.id, 0, { value: "example-old-key-0002" });
  await answer(first?.id, 1, { skip: true });
  await drainOutbox(f.db, f.handlers);
  expect(JSON.stringify(f.provider.calls[2]?.request.messages.at(-1))).toContain("use it first");
  const [, second] = await requests();
  await answer(second?.id, 0, { value: "example-old-key-0003" });
  await drainOutbox(f.db, f.handlers);

  expect(await requests()).toHaveLength(2);
  expect((await cards()).map((m) => m.meta.secretRequest)).toMatchObject([{ status: "delivered", trial: "refused" }]);
  expect((await agentMessages()).at(-1)?.body).toBe("The tracker refuses this key.");
});

test("a run that ends without saying how it went leaves no card being tested", async () => {
  const v = await start(
    (n) =>
      [
        call("request_secret", {
          purpose: "To read the errors",
          items: ["TRACKER_TOKEN", "OTHER_KEY"].map((name) => ({ name, kind: "key", purpose: "The tracker" })),
        }),
        call("read_errors", { key: "TRACKER_TOKEN" }),
      ][n - 1] ?? { chunks: ["The tracker has 4 errors."] },
  );
  await ask("@dev what is failing?");
  await drainOutbox(f.db, f.handlers);
  const [first] = await requests();
  await answerSecretItem(v.vault, f.owner.id, f.org.id, first?.id ?? "", 0, { value: GOOD });
  await answerSecretItem(v.vault, f.owner.id, f.org.id, first?.id ?? "", 1, { skip: true });
  await drainOutbox(f.db, f.handlers);
  expect(
    (
      await f.db
        .select()
        .from(schema.secretRequests)
        .where(eq(schema.secretRequests.id, first?.id ?? ""))
    )[0],
  ).toMatchObject({
    status: "delivered",
    trial: null,
  });
  expect((await cards())[0]?.meta.secretRequest).toMatchObject({ status: "delivered", trial: null });
});
