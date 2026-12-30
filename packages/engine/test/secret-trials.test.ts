import { afterEach, expect, test } from "bun:test";
import { asc, eq, schema } from "@agenteschat/db";
import { textOf } from "@agenteschat/providers";
import type { FakeReply } from "@agenteschat/providers/testing";
import {
  type AgentRun,
  answerSecretItem,
  cancelRun,
  createAgent,
  createMissionEngine,
  createReleaseAsksToolSource,
  createVaultItem,
  createVaultToolSource,
  drainOutbox,
  postPersonMessage,
  RESUME_MAX_AGE_MS,
  recordVaultUse,
  recoverStaleRuns,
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
const BAD = "example-old-key-0002";

/** An agent with the Vault, `request_secret` and one made-up service that takes only the value `GOOD`. */
async function start(replies: FakeReply[]) {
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
        name: "read_sensor",
        description: "Reads the temperature of a made-up greenhouse.",
        scope: "",
        inputSchema: { type: "object" },
        execute: async (input, ctx) => {
          const items = await f.db.select().from(schema.vaultItems);
          const item = items.find((i) => i.keyName === input.key);
          if (!item?.agentIds.includes(ctx.agentId)) return { content: "not shared with you", isError: true };
          await recordVaultUse(vault, ctx, item.id, { action: "key" });
          return { content: (await openItemValue(vault, item)) === GOOD ? "200: 19 degrees" : "401: unknown key" };
        },
      },
    ],
  };
  f = await setup({
    toolSources: [createVaultToolSource(vault), service],
    reply: (_request, call) => replies[call - 1] ?? { chunks: ["extra"] },
  });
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
  const answer = (id = "", index: number, input: { value: string } | { skip: true }) =>
    answerSecretItem(vault, f.owner.id, f.org.id, id, index, input);
  return { vault, key, answer };
}

const agentMessages = async () =>
  (await f.db.select().from(schema.messages).orderBy(asc(schema.messages.createdAt))).filter(
    (m) => m.authorType === "agent",
  );
const ask = async () => {
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev how warm was the greenhouse?",
  });
  await drainOutbox(f.db, f.handlers);
};
const calls = (...uses: [string, Record<string, unknown>][]): FakeReply => ({
  chunks: [],
  toolUses: uses.map(([name, input]) => ({ name, input })),
});
const secret = (input: Record<string, unknown>) => calls(["request_secret", input]);
const read = (...keys: string[]) => calls(...keys.map((key): [string, { key: string }] => ["read_sensor", { key }]));
const items = (names: string[], purpose = "The greenhouse") => ({
  purpose: "To chart the temperature",
  items: names.map((name) => ({ name, kind: "key", purpose })),
});
const requests = () => f.db.select().from(schema.secretRequests).orderBy(asc(schema.secretRequests.createdAt));
const cards = async () => (await agentMessages()).filter((m) => m.meta.secretRequest).map((m) => m.meta.secretRequest);
const NAMES = ["STATION_KEY", "SENSOR_KEY", "WEATHER_KEY", "PUMP_KEY"];
const [A = "", B = ""] = NAMES;
const REFUSED = "The station answered 401";

test("four saved keys are one press; the refused one opens its field again on the same card, then it says it worked", async () => {
  const v = await start([
    secret(items(NAMES)),
    // It would answer without having used them: held until it does.
    { chunks: ["I'll draw the chart."] },
    read(...NAMES),
    secret({ worked: NAMES.filter((name) => name !== B) }),
    secret({ name: B, purpose: REFUSED }),
    read(B),
    secret({ worked: [B] }),
    { chunks: ["It averaged 19 degrees."] },
  ]);
  for (const name of NAMES) await v.key(name, name === B ? BAD : GOOD);
  await ask();

  const [first] = await requests();
  if (!first) throw new Error("no request");
  const saved = await savedForSecretRequest(f.db, f.owner.id, f.org.id, first.id);
  expect(saved.map((s) => [s.index, s.team])).toEqual(NAMES.map((_, i) => [i, false]));
  const share = (ids: string[]) => shareSavedWithRequest(v.vault, f.owner.id, f.org.id, first.id, ids);
  // One that isn't offered: none of the others is shared either.
  await expect(share([...saved.map((s) => s.id), crypto.randomUUID()])).rejects.toMatchObject({
    name: "NotFoundError",
  });
  expect((await f.db.select().from(schema.vaultItems)).flatMap((i) => i.agentIds)).toEqual([]);
  const given = await share(saved.map((s) => s.id));
  expect(given).toMatchObject({ status: "delivered", trial: "testing" });
  expect(given.items?.map((i) => i.state)).toEqual(NAMES.map(() => "saved"));
  // What answered each, and when, stays on the server.
  expect(Object.keys(given.items?.[0] ?? {})).not.toContain("answeredAt");
  expect((await f.db.select().from(schema.vaultItems)).map((i) => i.agentIds)).toEqual(NAMES.map(() => [f.agent.id]));

  await drainOutbox(f.db, f.handlers);
  // Its first answer went to nobody: it was sent back to use them.
  const told = f.provider.calls[2]?.request.messages.filter((m) => m.role === "user").at(-1);
  expect(told && textOf(told.content)).toContain(`Not posted: a person gave you ${A}`);
  expect((await agentMessages()).map((m) => m.body)).not.toContain("I'll draw the chart.");

  // The same card, open again on the one that was refused, the others as they were given.
  const [, second] = await requests();
  expect(await cards()).toMatchObject([
    {
      id: second?.id,
      status: "pending",
      trial: "refused",
      items: NAMES.map((name) =>
        name === B ? { state: null, trial: "refused", purpose: REFUSED } : { state: "saved", trial: "worked" },
      ),
    },
  ]);

  await v.answer(second?.id, 1, { value: GOOD });
  await drainOutbox(f.db, f.handlers);
  expect(await cards()).toMatchObject([{ status: "delivered", trial: "worked" }]);
  expect((await agentMessages()).at(-1)?.body).toBe("It averaged 19 degrees.");
});

const again = secret({ name: A, purpose: REFUSED });

test.each([
  ["said by the agent", secret({ refused: [A] })],
  ["asked a third time", again],
  ["asked a third time beside another", secret(items([A, B], REFUSED))],
])("refused twice, %s: no new card, and the one there says it didn't work", async (_, final) => {
  const v = await start([
    secret(items([A, B])),
    // Said before any use: refused, so a card never says it worked on the agent's word alone.
    secret({ worked: [A] }),
    read(A),
    again,
    read(A),
    final,
    { chunks: ["The station takes no key of yours."] },
  ]);
  await ask();
  const [first] = await requests();
  await v.answer(first?.id, 0, { value: BAD });
  await v.answer(first?.id, 1, { skip: true });
  await drainOutbox(f.db, f.handlers);
  expect(JSON.stringify(f.provider.calls[2]?.request.messages.at(-1))).toContain("use it first");
  const [, second] = await requests();
  await v.answer(second?.id, 0, { value: BAD });
  await drainOutbox(f.db, f.handlers);

  expect(await requests()).toHaveLength(2);
  expect(await cards()).toMatchObject([{ status: "delivered", trial: "refused" }]);
  expect((await agentMessages()).at(-1)?.body).toBe("The station takes no key of yours.");
});

test.each([
  [
    "one by one",
    calls(["request_secret", { name: A, purpose: REFUSED }], ["request_secret", { name: B, purpose: REFUSED }]),
  ],
  ["with `items`", secret(items([A, B], REFUSED))],
])("two refused, asked again %s: both open on the same card, and no other", async (_, both) => {
  const v = await start([
    secret(items([A, B])),
    read(A, B),
    both,
    read(A, B),
    secret({ worked: [A, B] }),
    { chunks: ["It averaged 19 degrees."] },
  ]);
  await ask();
  const [first] = await requests();
  for (const index of [0, 1]) await v.answer(first?.id, index, { value: BAD });
  await drainOutbox(f.db, f.handlers);

  const [, second, ...more] = await requests();
  expect(more).toEqual([]);
  const open = { state: null, trial: "refused", purpose: REFUSED };
  expect(await cards()).toMatchObject([{ id: second?.id, status: "pending", trial: "refused", items: [open, open] }]);
  for (const index of [0, 1]) await v.answer(second?.id, index, { value: GOOD });
  await drainOutbox(f.db, f.handlers);
  expect(await cards()).toMatchObject([{ status: "delivered", trial: "worked" }]);
  expect((await agentMessages()).at(-1)?.body).toBe("It averaged 19 degrees.");
});

test("a replacement that was used stays used when another of its card is asked again after it", async () => {
  const v = await start([
    secret(items([A, B])),
    read(A, B),
    again,
    read(A),
    secret({ name: B, purpose: REFUSED }),
    read(B),
    secret({ worked: [A, B] }),
    { chunks: ["It averaged 19 degrees."] },
  ]);
  await ask();
  const answered = async (at: number, index: number, value: string) => {
    await v.answer((await requests())[at]?.id, index, { value });
  };
  await answered(0, 0, BAD);
  await answered(0, 1, BAD);
  await drainOutbox(f.db, f.handlers);
  await answered(1, 0, GOOD);
  await drainOutbox(f.db, f.handlers);
  await answered(2, 1, GOOD);
  await drainOutbox(f.db, f.handlers);
  expect(await cards()).toMatchObject([{ status: "delivered", trial: "worked" }]);
  expect((await agentMessages()).at(-1)?.body).toBe("It averaged 19 degrees.");
});

test("the one that worked is said in the turn that asks the other again: the card they share keeps it", async () => {
  const v = await start([
    secret(items([A, B])),
    read(A, B),
    calls(["request_secret", { name: A, purpose: REFUSED }], ["request_secret", { worked: [B] }]),
    read(A),
    secret({ worked: [A] }),
    { chunks: ["It averaged 19 degrees."] },
  ]);
  await ask();
  const [first] = await requests();
  await v.answer(first?.id, 0, { value: BAD });
  await v.answer(first?.id, 1, { value: GOOD });
  await drainOutbox(f.db, f.handlers);
  const [, second] = await requests();
  expect(await cards()).toMatchObject([
    { id: second?.id, trial: "refused", items: [{ state: null }, { state: "saved", trial: "worked" }] },
  ]);
  await v.answer(second?.id, 0, { value: GOOD });
  await drainOutbox(f.db, f.handlers);
  expect(await cards()).toMatchObject([{ status: "delivered", trial: "worked" }]);
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });

test.each<[string, (run: AgentRun) => Promise<unknown>]>([
  [
    "ends without saying how it went",
    async (run) => {
      // Never over with a key still being tested, whatever stops the server from then on.
      const publish = f.pubsub.publish.bind(f.pubsub);
      const over: unknown[] = [];
      f.pubsub.publish = async (...event) => {
        const [now] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
        if (now?.status === "done") over.push((await requests())[0]?.trial);
        await publish(...event);
      };
      await drainOutbox(f.db, f.handlers);
      expect(over).not.toBeEmpty();
      expect(over).not.toContain("testing");
    },
  ],
  ["is stopped before it goes on", (run) => cancelRun(deps(), f.owner.id, f.org.id, run.id)],
  [
    "is cut for good by a restart",
    async (run) => {
      await f.db.delete(schema.outbox);
      await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
      await recoverStaleRuns(deps(), { now: new Date(Date.now() + 2 * RESUME_MAX_AGE_MS) });
    },
  ],
  [
    "is stopped by its mission",
    (run) =>
      createMissionEngine(deps()).cancelRuns({
        orgId: f.org.id,
        agentId: run.agentId,
        channelId: run.channelId,
        threadRootId: run.threadRootId,
        actorId: null,
        reason: "stopped",
      }),
  ],
  [
    "is let go while it waits for its budget",
    async (run) => {
      await f.db
        .update(schema.agentRuns)
        .set({ transcript: { system: [], messages: [], waitingForBrain: { code: "budget" } } as never })
        .where(eq(schema.agentRuns.id, run.id));
      const ada = await createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name: "Ada", handle: "ada" },
        { model: "claude-sonnet-5-5" },
      );
      const [beside] = await f.db
        .insert(schema.agentRuns)
        .values({ ...run, id: Bun.randomUUIDv7(), agentId: ada.id, status: "running", transcript: null })
        .returning();
      if (!beside) throw new Error("no run");
      const ctx = {
        db: f.db,
        orgId: f.org.id,
        agentId: ada.id,
        runId: beside.id,
        channelId: run.channelId,
        threadRootId: run.threadRootId,
        triggerMessageId: run.triggerMessageId,
      };
      const [tool] = await createReleaseAsksToolSource({ pubsub: f.pubsub }).tools(ctx);
      expect((await tool?.execute({ agent: "dev", reason: "Answered" }, ctx))?.content).toStartWith("Released");
    },
  ],
])("a run that %s leaves no card being tested", async (_, end) => {
  const v = await start([secret(items([A, B])), read(A), { chunks: ["It averaged 19 degrees."] }]);
  await ask();
  const [first] = await requests();
  await v.answer(first?.id, 0, { value: GOOD });
  await v.answer(first?.id, 1, { skip: true });
  expect(await cards()).toMatchObject([{ status: "delivered", trial: "testing" }]);
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  await end(run);
  const [ended] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(["done", "canceled", "failed"]).toContain(ended?.status ?? "");
  expect((await requests()).map((r) => r.trial)).toEqual([null]);
  expect(await cards()).toMatchObject([{ status: "delivered", trial: null }]);
});
