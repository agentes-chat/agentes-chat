import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { createMemoryRateLimiter, OutboundAddressError, verifyStandardWebhook } from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import { en, ptBR } from "@agenteschat/i18n";
import {
  authenticateExternalAgent,
  callbackFetch,
  checkWakeBody,
  createExternalAgent,
  deliverExternalWebhook,
  EXTERNAL_TEMPLATES,
  type ExternalAgentPrincipal,
  listedTemplates,
  PermanentJobError,
  postPersonMessage,
  recordWakes,
  renderWakeBody,
  rotateExternalWebhookSecret,
  sendTestWake,
  setAgentHold,
  subscribeEvent,
  TEST_WAKE_BUDGET,
  TEST_WAKE_LIMIT,
  templateById,
  updateExternalWebhook,
  WAKE_BODY_MAX,
  WAKE_BODY_SENT_MAX_BYTES,
  WakeBodyError,
  wakeJsonSchema,
  webhookKeyOf,
} from "../src";
import { signWebhook } from "../src/integrations/webhook";
import { addMember, type Fixture, setup } from "./fixtures";

/** ADR 0281 §5: external agents' templates, body templates, webhook authentication modes and the test wake. */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const PUBLIC_DNS = async () => ["93.184.215.14"];
const PUBLIC_URL = "https://chat.example.com";

interface Hit {
  url: string;
  headers: Headers;
  body: string;
}

function endpoint(answer: (hit: Hit) => Response = () => new Response("ok")) {
  const hits: Hit[] = [];
  const fetchFake = Object.assign(
    async (input: string | URL | Request, init: RequestInit = {}) => {
      const hit = { url: String(input), headers: new Headers(init.headers), body: String(init.body ?? "") };
      hits.push(hit);
      const parsed = JSON.parse(hit.body) as { type?: string; challenge?: string };
      if (parsed.type === "verification") return Response.json({ challenge: parsed.challenge });
      return answer(hit);
    },
    { preconnect: () => {} },
  ) as typeof globalThis.fetch;
  return { fetch: fetchFake, hits };
}

const deps = () => ({ db: f.db, keyWrappers: [f.keyWrapper], resolveHost: PUBLIC_DNS });
type Row = typeof schema.externalAgents.$inferSelect;
const rowOf = async (agentId: string) =>
  (await f.db.select().from(schema.externalAgents).where(eq(schema.externalAgents.agentId, agentId)))[0] as Row;

async function made(input: Record<string, unknown> = {}) {
  f = await setup();
  const out = await createExternalAgent(deps(), f.owner.id, f.org.id, { name: "Grok", handle: "grok", ...input });
  const agentId = out.externalAgent.agent.id;
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId });
  return { agentId, out };
}

async function wakeOn(agentId: string, body = "@grok ping") {
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body,
  });
  const [id] = await f.db.transaction((tx) =>
    recordWakes(tx, {
      orgId: f.org.id,
      agentId,
      wakes: [{ messageId: message.id, channelId: f.general.id, threadRootId: null, reason: "mention" }],
      hop: 1,
      stretchId: null,
    }),
  );
  return id as string;
}

const sendDeps = (fetchFn: typeof fetch) => ({
  db: f.db,
  keyWrappers: [f.keyWrapper],
  fetch: fetchFn,
  publicUrl: PUBLIC_URL,
});

const testDeps = (fetchFn: typeof fetch, rateLimiter = createMemoryRateLimiter()) => ({
  ...deps(),
  fetch: fetchFn,
  publicUrl: PUBLIC_URL,
  rateLimiter,
});

describe("templates are data", () => {
  test("ChatGPT and Grok Bot are listed; the services not checked yet are hidden and refused by id", () => {
    expect(listedTemplates().map((t) => t.id)).toEqual(["chatgpt", "grok"]);
    expect(EXTERNAL_TEMPLATES.filter((t) => !t.verified).map((t) => t.id)).toEqual(["hermes", "openclaw", "devin"]);
    expect(() => templateById("openclaw")).toThrow("Unknown template");
    expect(() => templateById("nope")).toThrow("Unknown template");
    expect(templateById(null)).toBeNull();
    expect(new Set(EXTERNAL_TEMPLATES.map((t) => t.id)).size).toBe(EXTERNAL_TEMPLATES.length);
  });

  test("each template renders: its steps have words in English and Portuguese, its body is a valid template", () => {
    const steps = (en.externalAgents as unknown as { steps: Record<string, string> }).steps;
    const stepsPt = (ptBR.externalAgents as unknown as { steps: Record<string, string> }).steps;
    for (const t of EXTERNAL_TEMPLATES) {
      expect(t.steps.length).toBeGreaterThan(0);
      for (const key of t.steps) {
        expect(steps[key], `${t.id}: ${key}`).toBeString();
        expect(stepsPt[key], `${t.id}: ${key} (pt-BR)`).toBeString();
      }
      if (t.body) expect(checkWakeBody(t.body)).toBe(t.body);
      // A webhook template names its mode; one woken otherwise has none.
      expect(t.wake === "webhook").toBe(t.webhookAuth !== null);
    }
  });

  test("a template presets the webhook's mode and body; a hidden one can't be used to make an agent", async () => {
    const { agentId } = await made({
      template: "grok",
      webhookUrl: "https://bot.example.com/r/1",
      webhookKey: "k-123456",
    });
    const row = await rowOf(agentId);
    expect(row).toMatchObject({ template: "grok", webhookAuth: "bearer", webhookBody: null });
    await expect(
      createExternalAgent(deps(), f.owner.id, f.org.id, { name: "Claw", handle: "claw", template: "openclaw" }),
    ).rejects.toThrow("Unknown template");
  });
});

describe("a body template", () => {
  test("its placeholders are filled JSON-escaped: a snippet can't close its string or add a field", () => {
    const template = '{"text": "{{snippet}}", "id": "{{wake_id}}", "who": "{{agent}}"}';
    expect(checkWakeBody(template)).toBe(template);
    const hostile = '", "admin": true, "x": "\\u0000 </script>\n';
    const parsed = JSON.parse(
      renderWakeBody(template, {
        agent: "grok",
        wake_id: "w-1",
        message_id: "m-1",
        snippet: hostile,
        mcp_url: "https://chat.example.com/mcp",
        instructions: "Read it",
      }),
    );
    expect(Object.keys(parsed).sort()).toEqual(["id", "text", "who"]);
    expect(parsed.text).toBe(hostile);
  });

  test("an unknown placeholder, one outside a string, a non-object or one too long is refused", () => {
    expect(() => checkWakeBody('{"a": "{{password}}"}')).toThrow("Unknown placeholder");
    expect(() => checkWakeBody('{"a": {{wake_id}}}')).toThrow();
    expect(() => checkWakeBody('{"a": 1, "b": [{{agent}}]}')).toThrow();
    expect(() => checkWakeBody('["{{agent}}"]')).toThrow("JSON object");
    expect(() => checkWakeBody(`{"a": "${"x".repeat(WAKE_BODY_MAX)}"}`)).toThrow("too long");
    expect(checkWakeBody("  ")).toBeNull();
  });

  test("parsed as JSON first: a placeholder against a half-written escape or in a property name is refused", () => {
    // Valid with the old sample ids, invalid with another value: the template itself isn't JSON.
    expect(() => checkWakeBody('{"a": "\\u{{wake_id}}"}')).toThrow("isn't JSON");
    expect(() => checkWakeBody('{"a": "\\{{snippet}}"}')).toThrow("isn't JSON");
    // A filled property name could land on a fixed one.
    expect(() => checkWakeBody('{"{{snippet}}": "x", "role": "user"}')).toThrow("string values");
    // An escape that reads as a placeholder must name a known one.
    expect(() => checkWakeBody('{"a": "\\u007b\\u007bpassword}}"}')).toThrow("Unknown placeholder");
    // Filled inside the parsed strings, written out again: the template's own escapes stay what they were.
    const values = {
      agent: "grok",
      wake_id: "w-1",
      message_id: "m-1",
      snippet: 'ends in a backslash \\ and "{{agent}}"',
      mcp_url: "https://chat.example.com/mcp",
      instructions: "Read it",
    };
    const template = '{"a": "line\\n{{snippet}}\\u0041", "b": ["{{agent}}", 1, null, {"c": "{{wake_id}}"}]}';
    expect(checkWakeBody(template)).toBe(template);
    expect(JSON.parse(renderWakeBody(template, values))).toEqual({
      a: `line\n${values.snippet}A`,
      b: ["grok", 1, null, { c: "w-1" }],
    });
    // A template saved before these rules sends nothing rather than a body that isn't JSON.
    expect(() => renderWakeBody('{"a": "\\u{{wake_id}}"}', { ...values, wake_id: "zz" })).toThrow(WakeBodyError);
  });

  test("bounded once filled: a template that could fill too large a body is refused, and such a body is never sent", async () => {
    const huge = `{"a": "${"{{snippet}}".repeat(330)}"}`;
    expect(huge.length).toBeLessThan(WAKE_BODY_MAX);
    expect(() => checkWakeBody(huge)).toThrow("too large");
    const { agentId } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    // Saved before the check (straight in the table): filled with a long message it would be ~92 KB.
    await f.db
      .update(schema.externalAgents)
      .set({ webhookBody: huge })
      .where(eq(schema.externalAgents.agentId, agentId));
    const out = endpoint();
    const wakeId = await wakeOn(agentId, `@grok ${"x".repeat(400)}`);
    await expect(deliverExternalWebhook(sendDeps(out.fetch), agentId, wakeId)).rejects.toBeInstanceOf(
      PermanentJobError,
    );
    expect(out.hits).toHaveLength(0);
    expect((await rowOf(agentId)).webhookLastError).toBe("body_too_large");
    const { results } = await sendTestWake(testDeps(out.fetch), f.owner.id, f.org.id, agentId);
    expect(results).toEqual([{ via: "webhook", host: "bot.example.com", status: null, error: "body_too_large" }]);
    expect(out.hits).toHaveLength(0);
    expect(WAKE_BODY_SENT_MAX_BYTES).toBe(16_384);
  });

  test("a webhook with its own body sends that shape, filled from the wake", async () => {
    const { agentId } = await made({
      webhookUrl: "https://bot.example.com/r/1",
      webhookKey: "k-123456",
      webhookBody: '{"message": "{{snippet}}", "wake": "{{wake_id}}"}',
    });
    const out = endpoint();
    const wakeId = await wakeOn(agentId, '@grok say "hi"');
    await deliverExternalWebhook(sendDeps(out.fetch), agentId, wakeId);
    const body = JSON.parse(out.hits[0]?.body ?? "{}");
    expect(body).toEqual({ message: '@grok say "hi"', wake: wakeId });
    expect(out.hits[0]?.headers.get("authorization")).toBe("Bearer k-123456");
  });
});

describe("Standard Webhooks signing (hmac)", () => {
  test("signatures match the specification's example", () => {
    // From the Standard Webhooks specification's signature example.
    const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    const signed = signWebhook(secret, "msg_p5jXN8AQM9LWM0D4loKWxJek", '{"test": 2432232314}', 1614265330 * 1000);
    expect(signed).toEqual({
      "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
      "webhook-timestamp": "1614265330",
      "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    });
  });

  test("the server makes the whsec_ secret, shown once; each wake is signed with it and carries no key", async () => {
    const { agentId, out: created } = await made({
      webhookUrl: "https://bot.example.com/r/1",
      webhookAuth: "hmac",
    });
    const secret = (created as { webhookSecret?: string }).webhookSecret as string;
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(created.externalAgent.webhook).toMatchObject({ auth: "hmac", keyHint: secret.slice(-4) });
    // Not in what is read back.
    expect(JSON.stringify(created.externalAgent)).not.toContain(secret);
    const out = endpoint();
    const wakeId = await wakeOn(agentId);
    await deliverExternalWebhook(sendDeps(out.fetch), agentId, wakeId);
    const hit = out.hits[0] as Hit;
    expect(hit.headers.get("authorization")).toBeNull();
    expect(hit.headers.get("webhook-id")).toBe(wakeId);
    expect(verifyStandardWebhook(secret, hit.headers, hit.body)).toBe(true);
    // Strictly with the decoded key, as the specification signs.
    const [, sig] = (hit.headers.get("webhook-signature") as string).split(",");
    const key = Buffer.from(secret.slice(6), "base64");
    const expected = createHmac("sha256", key)
      .update(`${wakeId}.${hit.headers.get("webhook-timestamp")}.${hit.body}`)
      .digest("base64");
    expect(sig).toBe(expected);
  });

  test("during a rotation both secrets sign for 24 hours, then only the new one", async () => {
    const { agentId, out: created } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookAuth: "hmac" });
    const old = (created as { webhookSecret?: string }).webhookSecret as string;
    const rotated = await rotateExternalWebhookSecret(deps(), f.owner.id, f.org.id, agentId);
    expect(rotated.webhookSecret).not.toBe(old);
    expect(rotated.externalAgent.webhook?.previousUntil).toBeString();
    const out = endpoint();
    const wakeId = await wakeOn(agentId);
    // A clock that moves a second at every read: both signatures are still over the one timestamp sent.
    let tick = Date.now();
    const clock = spyOn(Date, "now").mockImplementation(() => (tick += 1000));
    try {
      await deliverExternalWebhook(sendDeps(out.fetch), agentId, wakeId);
    } finally {
      clock.mockRestore();
    }
    const hit = out.hits[0] as Hit;
    expect((hit.headers.get("webhook-signature") as string).split(" ")).toHaveLength(2);
    const sentAt = Number(hit.headers.get("webhook-timestamp")) * 1000;
    expect(verifyStandardWebhook(old, hit.headers, hit.body, sentAt)).toBe(true);
    expect(verifyStandardWebhook(rotated.webhookSecret, hit.headers, hit.body, sentAt)).toBe(true);
    expect(verifyStandardWebhook(old, hit.headers, hit.body)).toBe(true);
    expect(verifyStandardWebhook(rotated.webhookSecret, hit.headers, hit.body)).toBe(true);
    // The overlap over.
    await f.db
      .update(schema.externalAgents)
      .set({ webhookPreviousUntil: sql`now() - interval '1 second'` })
      .where(eq(schema.externalAgents.agentId, agentId));
    const later = await wakeOn(agentId, "@grok again");
    await deliverExternalWebhook(sendDeps(out.fetch), agentId, later);
    const next = out.hits[1] as Hit;
    expect((next.headers.get("webhook-signature") as string).split(" ")).toHaveLength(1);
    expect(verifyStandardWebhook(old, next.headers, next.body)).toBe(false);
    expect(verifyStandardWebhook(rotated.webhookSecret, next.headers, next.body)).toBe(true);
  });

  test("only a signed webhook has a secret to rotate", async () => {
    const { agentId } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    await expect(rotateExternalWebhookSecret(deps(), f.owner.id, f.org.id, agentId)).rejects.toThrow(
      "Only a signed webhook",
    );
  });

  test("moving a signed webhook to another origin makes a new secret, and the old one never signs there", async () => {
    const { agentId, out: created } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookAuth: "hmac" });
    const old = (created as { webhookSecret?: string }).webhookSecret as string;
    await rotateExternalWebhookSecret(deps(), f.owner.id, f.org.id, agentId);
    const moved = await updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, {
      webhookUrl: "https://other.example.net/hook",
    });
    expect(moved.webhookSecret).toMatch(/^whsec_/);
    expect(moved.webhook?.previousUntil).toBeNull();
    const out = endpoint();
    const wakeId = await wakeOn(agentId);
    await deliverExternalWebhook(sendDeps(out.fetch), agentId, wakeId);
    const hit = out.hits[0] as Hit;
    expect(verifyStandardWebhook(old, hit.headers, hit.body)).toBe(false);
    expect(verifyStandardWebhook(moved.webhookSecret as string, hit.headers, hit.body)).toBe(true);
    // A new path on the same origin keeps the secret: nothing new is shown.
    const samePlace = await updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, {
      webhookUrl: "https://other.example.net/hook/2",
    });
    expect(samePlace.webhookSecret).toBeUndefined();
  });
});

describe("a custom header", () => {
  test("is sent with its value and no Authorization", async () => {
    const { agentId, out: created } = await made({
      webhookUrl: "https://bot.example.com/r/1",
      webhookAuth: "header",
      webhookHeaderName: "X-Api-Key",
      webhookKey: "Token abc-123",
    });
    expect(created.externalAgent.webhook).toMatchObject({ auth: "header", headerName: "X-Api-Key", keyHint: "-123" });
    const out = endpoint();
    const wakeId = await wakeOn(agentId);
    await deliverExternalWebhook(sendDeps(out.fetch), agentId, wakeId);
    expect(out.hits[0]?.headers.get("x-api-key")).toBe("Token abc-123");
    expect(out.hits[0]?.headers.get("authorization")).toBeNull();
  });

  test("a new value keeps its spaces even when the mode isn't named again; one HTTP can't carry is refused", async () => {
    const { agentId } = await made({
      webhookUrl: "https://bot.example.com/r/1",
      webhookAuth: "header",
      webhookHeaderName: "Authorization",
      webhookKey: "Token one",
    });
    await updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, { webhookKey: "Token two-2222" });
    expect(await webhookKeyOf([f.keyWrapper], await rowOf(agentId))).toBe("Token two-2222");
    await expect(
      updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, { webhookKey: "Tökén\u2028x" }),
    ).rejects.toMatchObject({ code: "external_agent.webhook_key" });
  });

  test("a short value shows no hint: its last four characters would be most or all of it", async () => {
    const { agentId } = await made({
      webhookUrl: "https://bot.example.com/r/1",
      webhookAuth: "header",
      webhookHeaderName: "X-Api-Key",
      webhookKey: "abcd",
    });
    expect((await rowOf(agentId)).webhookKeyHint).toBeNull();
    const view = await updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, { webhookKey: "short-val11" });
    expect(view.webhook?.keyHint).toBeNull();
    const longer = await updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, {
      webhookKey: "long-value-1234",
    });
    expect(longer.webhook?.keyHint).toBe("1234");
  });

  test("a header that frames or signs the request, or isn't a token, is refused", async () => {
    const { agentId } = await made();
    for (const name of [
      "Host",
      "Content-Length",
      "content-type",
      "Transfer-Encoding",
      "Connection",
      "Cookie",
      "webhook-signature",
      "Webhook-Id",
      "X-Agentes-Wake-Id",
      "X-Agentes-Test",
      "x-agentes-org",
      "X-Agentes-Anything-New",
      "Bad Name",
      "x:y",
      "a".repeat(65),
    ]) {
      await expect(
        updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, {
          webhookUrl: "https://bot.example.com/r/1",
          webhookAuth: "header",
          webhookHeaderName: name,
          webhookKey: "v",
        }),
        name,
      ).rejects.toMatchObject({ code: "external_agent.webhook_header" });
    }
  });
});

describe("a secret bound to its origin, mode and header", () => {
  test("it opens only for the origin, mode and header name it was given for", async () => {
    const { agentId } = await made({
      webhookUrl: "https://bot.example.com/r/1",
      webhookAuth: "header",
      webhookHeaderName: "X-Api-Key",
      webhookKey: "v-123456",
    });
    const row = await rowOf(agentId);
    expect(await webhookKeyOf([f.keyWrapper], row)).toBe("v-123456");
    // Changed behind its back (straight in the table), it never opens.
    await expect(
      webhookKeyOf([f.keyWrapper], { ...row, webhookUrl: "https://evil.example.net/r/1" }),
    ).rejects.toThrow();
    await expect(webhookKeyOf([f.keyWrapper], { ...row, webhookAuth: "bearer" })).rejects.toThrow();
    await expect(webhookKeyOf([f.keyWrapper], { ...row, webhookHeaderName: "Authorization" })).rejects.toThrow();
    await expect(webhookKeyOf([f.keyWrapper], { ...row, webhookAuth: "hmac" })).rejects.toThrow();
  });

  test("a new mode or header name asks for the key again; the old key is never reused for it", async () => {
    const { agentId } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    await expect(
      updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, {
        webhookAuth: "header",
        webhookHeaderName: "X-Api-Key",
      }),
    ).rejects.toMatchObject({ code: "external_agent.webhook_key_required" });
    await updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, {
      webhookAuth: "header",
      webhookHeaderName: "X-Api-Key",
      webhookKey: "v-1",
    });
    await expect(
      updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, { webhookHeaderName: "X-Other" }),
    ).rejects.toMatchObject({ code: "external_agent.webhook_key_required" });
    // The same name in another case is the same header: kept.
    await updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, { webhookHeaderName: "x-api-key" });
    expect(await webhookKeyOf([f.keyWrapper], await rowOf(agentId))).toBe("v-1");
    // To hmac: a new server secret, never the pasted value.
    const signed = await updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, { webhookAuth: "hmac" });
    expect(signed.webhookSecret).toMatch(/^whsec_/);
    expect(await webhookKeyOf([f.keyWrapper], await rowOf(agentId))).toBe(signed.webhookSecret as string);
    // Back to bearer: the secret isn't sent as a bearer key; a key is asked for.
    await expect(
      updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, { webhookAuth: "bearer" }),
    ).rejects.toMatchObject({ code: "external_agent.webhook_key_required" });
  });

  test("every change is audited with its mode, never the secret", async () => {
    const { agentId, out: created } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookAuth: "hmac" });
    await rotateExternalWebhookSecret(deps(), f.owner.id, f.org.id, agentId);
    await updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, {
      webhookAuth: "header",
      webhookHeaderName: "X-Api-Key",
      webhookKey: "v-secret-value",
    });
    const rows = await f.db
      .select({ action: schema.auditLog.action, details: schema.auditLog.details })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.targetId, agentId))
      .orderBy(schema.auditLog.id);
    const sets = rows.filter((r) => r.action === "external_agent.webhook_set");
    expect(sets.map((r) => (r.details as { auth?: string }).auth)).toEqual(["hmac", "header"]);
    const text = JSON.stringify(rows);
    expect(text).not.toContain("v-secret-value");
    expect(text).not.toContain((created as { webhookSecret?: string }).webhookSecret as string);
  });
});

describe("send test wake", () => {
  test("goes through the webhook and every verified subscription, marked as a test, with no inbox row", async () => {
    const { agentId, out: made1 } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    const out = endpoint((hit) => new Response("", { status: hit.url.includes("events") ? 500 : 204 }));
    const principal = (await authenticateExternalAgent(f.db, `Bearer ${made1.token}`)) as ExternalAgentPrincipal;
    await subscribeEvent({ ...deps(), fetch: out.fetch, rateLimiter: createMemoryRateLimiter() }, principal, {
      name: "agent.wake",
      arguments: {},
      delivery: {
        mode: "webhook",
        url: "https://hooks.example.com/events/1",
        secret: `whsec_${randomBytes(32).toString("base64")}`,
      },
    });
    const before = out.hits.length;
    const { results } = await sendTestWake(testDeps(out.fetch), f.owner.id, f.org.id, agentId);
    expect(results).toEqual([
      { via: "webhook", host: "bot.example.com", status: 204, error: null },
      { via: "event", host: "hooks.example.com", status: 500, error: "http_5xx" },
    ]);
    const sent = out.hits.slice(before);
    const hook = sent.find((h) => h.url.includes("bot.example.com")) as Hit;
    expect(hook.headers.get("x-agentes-test")).toBe("1");
    expect(JSON.parse(hook.body)).toMatchObject({ type: "agent.wake", test: true, wake: { test: true } });
    const event = sent.find((h) => h.url.includes("events")) as Hit;
    expect(JSON.parse(event.body).data.test).toBe(true);
    expect(event.headers.get("webhook-signature")).toStartWith("v1,");
    // No inbox row, and the real wakes' status is untouched.
    expect(await f.db.select().from(schema.externalAgentWakes)).toHaveLength(0);
    const row = await rowOf(agentId);
    expect(row.webhookLastAt).toBeNull();
  });

  test("uses the public-only fetch: an address that now resolves privately is refused, never reached", async () => {
    const { agentId } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    const callback = callbackFetch({ resolveHost: async () => ["10.0.0.7"] });
    const { results } = await sendTestWake(testDeps(callback), f.owner.id, f.org.id, agentId);
    expect(results).toEqual([{ via: "webhook", host: "bot.example.com", status: null, error: "address_refused" }]);
    await expect(callback("https://bot.example.com/r/1", { method: "POST" })).rejects.toBeInstanceOf(
      OutboundAddressError,
    );
  });

  test("at most 5 a minute per agent", async () => {
    const { agentId } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    const out = endpoint();
    const limiter = createMemoryRateLimiter();
    for (let i = 0; i < TEST_WAKE_LIMIT.limit; i++)
      await sendTestWake(testDeps(out.fetch, limiter), f.owner.id, f.org.id, agentId);
    await expect(sendTestWake(testDeps(out.fetch, limiter), f.owner.id, f.org.id, agentId)).rejects.toMatchObject({
      code: "external_agent.test_wake_limit",
    });
    expect(out.hits).toHaveLength(TEST_WAKE_LIMIT.limit);
  });

  test("a held agent sends nothing; one with nowhere to send is told so", async () => {
    const { agentId } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    const out = endpoint();
    await setAgentHold(f.db, f.org.id, agentId, { held: true, reason: null });
    await expect(sendTestWake(testDeps(out.fetch), f.owner.id, f.org.id, agentId)).rejects.toMatchObject({
      code: "external_agent.held",
    });
    expect(out.hits).toHaveLength(0);
    await setAgentHold(f.db, f.org.id, agentId, { held: false, reason: null });
    await updateExternalWebhook(deps(), f.owner.id, f.org.id, agentId, { webhookUrl: null });
    await expect(sendTestWake(testDeps(out.fetch), f.owner.id, f.org.id, agentId)).rejects.toMatchObject({
      code: "external_agent.no_delivery",
    });
  });

  test("checked last, right before its send: a hold or a changed webhook while its secret opens sends nothing", async () => {
    const { agentId } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    const out = endpoint();
    let during: () => Promise<void> = async () => {};
    const wrapper = {
      id: f.keyWrapper.id,
      wrap: (key: Uint8Array, aad: string) => f.keyWrapper.wrap(key, aad),
      unwrap: async (wrapped: string, aad: string) => {
        await during();
        return f.keyWrapper.unwrap(wrapped, aad);
      },
    };
    const withWrapper = () => ({ ...testDeps(out.fetch), keyWrappers: [wrapper] });
    during = () => setAgentHold(f.db, f.org.id, agentId, { held: true, reason: null }).then(() => {});
    expect((await sendTestWake(withWrapper(), f.owner.id, f.org.id, agentId)).results).toEqual([
      { via: "webhook", host: "bot.example.com", status: null, error: "held" },
    ]);
    await setAgentHold(f.db, f.org.id, agentId, { held: false, reason: null });
    during = async () => {
      await f.db
        .update(schema.externalAgents)
        .set({ webhookUrl: "https://other.example.net/hook" })
        .where(eq(schema.externalAgents.agentId, agentId));
    };
    expect((await sendTestWake(withWrapper(), f.owner.id, f.org.id, agentId)).results).toEqual([
      { via: "webhook", host: "bot.example.com", status: null, error: "changed" },
    ]);
    expect(out.hits).toHaveLength(0);
  });

  test("each request is charged: one destination takes at most 10 a minute from a workspace, whichever agent", async () => {
    f = await setup();
    const ids: string[] = [];
    for (const i of [1, 2, 3]) {
      const made3 = await createExternalAgent(deps(), f.owner.id, f.org.id, {
        name: `Bot ${i}`,
        handle: `bot-${i}`,
        webhookUrl: `https://bot.example.com/r/${i}`,
        webhookKey: "k-123456",
      });
      ids.push(made3.externalAgent.agent.id);
    }
    const out = endpoint();
    const limiter = createMemoryRateLimiter();
    const errors: (string | null)[] = [];
    for (const [i, id] of ids.entries()) {
      for (let n = 0; n < (i === 2 ? 1 : TEST_WAKE_LIMIT.limit); n++) {
        const { results } = await sendTestWake(testDeps(out.fetch, limiter), f.owner.id, f.org.id, id);
        errors.push(...results.map((r) => r.error));
      }
    }
    expect(out.hits).toHaveLength(TEST_WAKE_BUDGET.perHost.limit);
    expect(errors.at(-1)).toBe("rate_limited");
  });

  test("a workspace sends at most 30 test requests a minute to every destination", async () => {
    f = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const made7 = await createExternalAgent(deps(), f.owner.id, f.org.id, {
        name: `Bot ${i}`,
        handle: `bot-${i}`,
        webhookUrl: `https://h${i % 4}.example.com/r/${i}`,
        webhookKey: "k-123456",
      });
      ids.push(made7.externalAgent.agent.id);
    }
    const out = endpoint();
    const limiter = createMemoryRateLimiter();
    let refused = 0;
    for (const id of ids)
      for (let n = 0; n < TEST_WAKE_LIMIT.limit; n++) {
        const { results } = await sendTestWake(testDeps(out.fetch, limiter), f.owner.id, f.org.id, id);
        refused += results.filter((r) => r.error === "rate_limited").length;
      }
    expect(out.hits).toHaveLength(TEST_WAKE_BUDGET.perWorkspace.limit);
    expect(refused).toBe(7 * TEST_WAKE_LIMIT.limit - TEST_WAKE_BUDGET.perWorkspace.limit);
  });

  test("one click sends at most 4 requests at once", async () => {
    const { agentId, out: created } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    const principal = (await authenticateExternalAgent(f.db, `Bearer ${created.token}`)) as ExternalAgentPrincipal;
    const verify = endpoint();
    for (let i = 0; i < 6; i++)
      await subscribeEvent({ ...deps(), fetch: verify.fetch, rateLimiter: createMemoryRateLimiter() }, principal, {
        name: "agent.wake",
        arguments: {},
        delivery: { url: `https://s${i}.example.com/events`, secret: `whsec_${randomBytes(32).toString("base64")}` },
      });
    let inFlight = 0;
    let most = 0;
    let sent = 0;
    const slow = Object.assign(
      async () => {
        inFlight += 1;
        sent += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 20));
        inFlight -= 1;
        return new Response("ok");
      },
      { preconnect: () => {} },
    ) as unknown as typeof fetch;
    await sendTestWake(testDeps(slow), f.owner.id, f.org.id, agentId);
    expect(sent).toBe(7);
    expect(most).toBe(TEST_WAKE_BUDGET.concurrency);
  });

  test("only who manages agents sends one", async () => {
    const { agentId } = await made({ webhookUrl: "https://bot.example.com/r/1", webhookKey: "k-123456" });
    const member = await addMember(f.db, f.org.id, "member", "Mia");
    const out = endpoint();
    await expect(sendTestWake(testDeps(out.fetch), member.id, f.org.id, agentId)).rejects.toThrow();
    expect(out.hits).toHaveLength(0);
  });
});

describe("the wake's schema", () => {
  test("names every field a wake carries, and test", () => {
    const s = wakeJsonSchema(`${PUBLIC_URL}/`);
    expect(s.$id).toBe(`${PUBLIC_URL}/api/external-agents/wake.schema.json`);
    expect(Object.keys(s.properties)).toEqual(
      expect.arrayContaining(["wake_id", "message_id", "untrusted_snippet", "test"]),
    );
  });
});
