import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createMemoryRateLimiter, verifyStandardWebhook } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  authenticateExternalAgent,
  createExternalAgent,
  deliverExternalWebhook,
  deliverWakeEvent,
  deliveryIdOf,
  drainOutbox,
  type ExternalAgentPrincipal,
  handOffExternalRun,
  PermanentJobError,
  postAsExternalAgent,
  postPersonMessage,
  readInbox,
  recordWakes,
  subscribeEvent,
  subscriptionIdOf,
  wakeExternalInThread,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/** External agents (ADR 0281): the hand-off, the inbox, and both ways a wake leaves. */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const PUBLIC_DNS = async () => ["93.184.215.14"];
const HOOK = "https://hooks.example.com/mcp-events/1";
const newSecret = () => `whsec_${randomBytes(32).toString("base64")}`;

interface Hit {
  url: string;
  headers: Headers;
  body: string;
}

function endpoint(answer: (hit: Hit) => Response) {
  const hits: Hit[] = [];
  const fetch = Object.assign(
    async (input: string | URL | Request, init: RequestInit = {}) => {
      const hit = { url: String(input), headers: new Headers(init.headers), body: String(init.body ?? "") };
      hits.push(hit);
      const parsed = JSON.parse(hit.body) as { type?: string; challenge?: string };
      if (parsed.type === "verification") return Response.json({ challenge: parsed.challenge });
      return answer(hit);
    },
    { preconnect: () => {} },
  ) as typeof fetch;
  return { fetch, hits };
}

async function made(webhook?: { webhookUrl: string; webhookKey: string }) {
  f = await setup();
  const out = await createExternalAgent(
    { db: f.db, keyWrappers: [f.keyWrapper], resolveHost: PUBLIC_DNS },
    f.owner.id,
    f.org.id,
    { name: "Grok", handle: "grok", ...webhook },
  );
  const agentId = out.externalAgent.agent.id;
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId });
  const principal = (await authenticateExternalAgent(f.db, `Bearer ${out.token}`)) as ExternalAgentPrincipal;
  return { agentId, principal };
}

const say = (body: string, threadId?: string) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body,
    ...(threadId ? { threadId } : {}),
  });

const traffic = () => ({ db: f.db, pubsub: f.pubsub, rateLimiter: createMemoryRateLimiter() });

describe("ids", () => {
  test("a subscription's id is its key's; an event's id is header-safe and differs per subscription", () => {
    const a = subscriptionIdOf("token:x", HOOK, "agent.wake", {});
    expect(a).toBe(subscriptionIdOf("token:x", HOOK, "agent.wake", {}));
    expect(a).not.toBe(subscriptionIdOf("grant:y", HOOK, "agent.wake", {}));
    const one = deliveryIdOf(a, "wake-1");
    expect(one).toMatch(/^evt_[A-Za-z0-9_-]{22}$/);
    expect(one).not.toBe(deliveryIdOf(subscriptionIdOf("grant:y", HOOK, "agent.wake", {}), "wake-1"));
  });
});

describe("the hand-off", () => {
  test("a mention's run ends without a model call; messages it took meanwhile are wakes too, never handed on", async () => {
    const { agentId } = await made();
    const posted = await say("@grok first");
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agentId));
    expect(run).toBeDefined();
    // A second message reaches the queued run before it is executed.
    const second = await say("@grok and second");
    expect(await handOffExternalRun({ db: f.db, pubsub: f.pubsub }, run?.id as string)).toBe(true);
    const [ended] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, run?.id as string));
    expect(ended).toMatchObject({ status: "done", turns: 0, pendingMessageIds: [] });
    expect(f.provider.calls).toHaveLength(0);
    const inbox = await readInbox(f.db, f.org.id, agentId, {});
    expect(inbox.items.map((w) => w.message_id)).toContain(posted.id);
    // The second came either into that run's inbox or as a run of its own: either way it wakes the agent once.
    await drainOutbox(f.db, f.handlers);
    const all = await readInbox(f.db, f.org.id, agentId, {});
    expect(all.items.filter((w) => w.message_id === second.id)).toHaveLength(1);
  });

  test("another agent's run is not touched", async () => {
    await made();
    await say("@dev hello");
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
    expect(await handOffExternalRun({ db: f.db }, run?.id as string)).toBe(false);
  });
});

describe("posting as the agent", () => {
  test("an answer to a wake carries its hop and stretch; in a channel it goes under the message", async () => {
    const { agentId, principal } = await made();
    const asked = await say("@grok what's new?");
    await drainOutbox(f.db, f.handlers);
    const [wake] = await f.db
      .select()
      .from(schema.externalAgentWakes)
      .where(eq(schema.externalAgentWakes.agentId, agentId));
    const out = await postAsExternalAgent(traffic(), principal, { replyTo: asked.id, text: "All quiet." });
    const [row] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, out.message.id));
    expect(row).toMatchObject({ threadId: asked.id, hop: wake?.hop, authorAgentId: agentId });
  });

  test("a read-only connection can't post", async () => {
    const { principal } = await made();
    const asked = await say("@grok hi");
    await expect(
      postAsExternalAgent(traffic(), { ...principal, scopes: ["read"] }, { replyTo: asked.id, text: "x" }),
    ).rejects.toThrow();
  });

  test("an agent's reply in its thread never wakes it (two external agents can't wake each other forever)", async () => {
    const { agentId } = await made();
    const root = await say("@grok start");
    await drainOutbox(f.db, f.handlers);
    const woken = await wakeExternalInThread(f.db, {
      id: Bun.randomUUIDv7(),
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: root.id,
      authorType: "agent",
      mentionedAgentIds: [],
      mentionedUserIds: [],
    });
    expect(woken).toBe(0);
    const wakes = await f.db
      .select()
      .from(schema.externalAgentWakes)
      .where(eq(schema.externalAgentWakes.agentId, agentId));
    expect(wakes).toHaveLength(1);
  });
});

describe("MCP event delivery", () => {
  async function subscribed(answer: (hit: Hit) => Response) {
    const { agentId, principal } = await made();
    const out = endpoint(answer);
    const deps = {
      db: f.db,
      keyWrappers: [f.keyWrapper],
      fetch: out.fetch,
      rateLimiter: createMemoryRateLimiter(),
      resolveHost: PUBLIC_DNS,
    };
    const secret = newSecret();
    const sub = await subscribeEvent(deps, principal, {
      name: "agent.wake",
      arguments: {},
      delivery: { mode: "webhook", url: HOOK, secret },
    });
    return { agentId, principal, deps, out, secret, sub };
  }

  async function wake(agentId: string) {
    const posted = await say("@grok ping");
    const [id] = await f.db.transaction((tx) =>
      recordWakes(tx, {
        orgId: f.org.id,
        agentId,
        wakes: [{ messageId: posted.id, channelId: f.general.id, threadRootId: null, reason: "mention" }],
        hop: 1,
        stretchId: null,
      }),
    );
    return id as string;
  }

  test("a 5xx is tried again; a 413 is final", async () => {
    let status = 503;
    const { agentId, deps, sub } = await subscribed(() => new Response("", { status }));
    const id = await wake(agentId);
    await expect(deliverWakeEvent(deps, sub.id, id)).rejects.toThrow("503");
    status = 413;
    await expect(deliverWakeEvent(deps, sub.id, id)).rejects.toBeInstanceOf(PermanentJobError);
    const [row] = await f.db
      .select()
      .from(schema.mcpEventSubscriptions)
      .where(eq(schema.mcpEventSubscriptions.id, sub.id));
    expect(row).toMatchObject({ lastError: "http_4xx", active: true });
  });

  test("failing for over an hour suspends delivery until a refresh", async () => {
    const { agentId, deps, sub, principal, secret } = await subscribed(() => new Response("", { status: 500 }));
    await f.db
      .update(schema.mcpEventSubscriptions)
      .set({ failedSince: new Date(Date.now() - 2 * 3600_000) })
      .where(eq(schema.mcpEventSubscriptions.id, sub.id));
    const id = await wake(agentId);
    await expect(deliverWakeEvent(deps, sub.id, id)).rejects.toThrow();
    const [suspended] = await f.db
      .select()
      .from(schema.mcpEventSubscriptions)
      .where(eq(schema.mcpEventSubscriptions.id, sub.id));
    expect(suspended?.active).toBe(false);
    const refreshed = await subscribeEvent(deps, principal, {
      name: "agent.wake",
      arguments: {},
      delivery: { url: HOOK, secret },
    });
    expect(refreshed.deliveryStatus).toMatchObject({ active: true, lastError: "http_5xx" });
  });

  test("a new secret on refresh signs alongside the old one for a while", async () => {
    const { agentId, deps, sub, principal, secret, out } = await subscribed(() => new Response("ok"));
    const next = newSecret();
    await subscribeEvent(deps, principal, { name: "agent.wake", arguments: {}, delivery: { url: HOOK, secret: next } });
    const id = await wake(agentId);
    await deliverWakeEvent(deps, sub.id, id);
    const hit = out.hits.at(-1) as Hit;
    expect(verifyStandardWebhook(secret, hit.headers, hit.body)).toBe(true);
    expect(verifyStandardWebhook(next, hit.headers, hit.body)).toBe(true);
  });

  test("a revoked connection's subscription ends at its next delivery", async () => {
    const { agentId, deps, sub } = await subscribed(() => new Response("ok"));
    const [grant] = await f.db
      .insert(schema.appGrants)
      .values({
        orgId: f.org.id,
        userId: f.owner.id,
        kind: "oauth",
        displayKind: "https",
        displayName: "ChatGPT",
        scopes: ["read", "write"],
        agentId,
        revokedAt: new Date(),
      })
      .returning();
    await f.db
      .update(schema.mcpEventSubscriptions)
      .set({ grantId: grant?.id })
      .where(eq(schema.mcpEventSubscriptions.id, sub.id));
    await deliverWakeEvent(deps, sub.id, await wake(agentId));
    const left = await f.db
      .select()
      .from(schema.mcpEventSubscriptions)
      .where(and(eq(schema.mcpEventSubscriptions.agentId, agentId)));
    expect(left).toHaveLength(0);
  });
});

describe("the outgoing webhook", () => {
  test("a 404 is final; a 429 is tried again; the outcome shows on its settings", async () => {
    const { agentId } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    let status = 429;
    const out = endpoint(() => new Response("", { status }));
    const deps = { db: f.db, keyWrappers: [f.keyWrapper], fetch: out.fetch, publicUrl: "https://chat.example.com" };
    const posted = await say("@grok hi");
    const [id] = await f.db.transaction((tx) =>
      recordWakes(tx, {
        orgId: f.org.id,
        agentId,
        wakes: [{ messageId: posted.id, channelId: f.general.id, threadRootId: null, reason: "mention" }],
        hop: 1,
        stretchId: null,
      }),
    );
    await expect(deliverExternalWebhook(deps, agentId, id as string)).rejects.toThrow("429");
    status = 404;
    await expect(deliverExternalWebhook(deps, agentId, id as string)).rejects.toBeInstanceOf(PermanentJobError);
    expect(out.hits[0]?.headers.get("authorization")).toBe("Bearer k-123456");
    const [row] = await f.db.select().from(schema.externalAgents).where(eq(schema.externalAgents.agentId, agentId));
    expect(row?.webhookLastError).toBe("http_404");
  });
});
