import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  activateJevProvider,
  activeJevProvider,
  callJev,
  checkJevProvider,
  createJevKey,
  createLocalKeyWrapper,
  createOrganization,
  jevVisionUsable,
  listJevProviders,
  ProviderNoVisionError,
  removeJevProvider,
  saveJevProvider,
  setJevProvider,
  validateBaseUrl,
  validateModel,
  validateProviderKey,
  validateProviderName,
} from "../src";
import { type Fixture, SECRET, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  // A test without a database after one with it doesn't close that one again.
  f = undefined as unknown as Fixture;
  // The provider channel is the process's own state: every test leaves it off.
  setJevProvider(null);
});

/** A fake provider: it speaks TypeSafe's protocol, and it records what it was called with. */
function fakeProvider(status = 200) {
  const calls: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      auth: new Headers(init.headers).get("authorization"),
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    });
    return Response.json(
      status < 300
        ? { answers: { ok: { noul: 1 } }, usage: { input_tokens: 12, output_tokens: 3 } }
        : { detail: { error_type: "authentication_error" } },
      { status },
    );
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const clock = { now: 1_800_000_000_000 };

/** The provider's own key wrapper, and the list that opens it. */
function wrappers() {
  const keyWrapper = createLocalKeyWrapper(SECRET);
  return { keyWrapper, keyWrappers: [keyWrapper] };
}

describe("what a provider may be", () => {
  test("the address is an http or https URL, and the protocol's path is appended to it", () => {
    expect(validateBaseUrl("http://127.0.0.1:8000/")).toBe("http://127.0.0.1:8000");
    expect(validateBaseUrl("https://decision.internal")).toBe("https://decision.internal");
    expect(() => validateBaseUrl("127.0.0.1:8000")).toThrow();
    expect(() => validateBaseUrl("ftp://decision.internal")).toThrow();
  });

  test("the model's name is printable, and the name is not empty", () => {
    expect(validateModel("typed-decisions")).toBe("typed-decisions");
    expect(() => validateModel("two words")).toThrow();
    expect(() => validateModel("")).toThrow();
    expect(validateProviderName("  Laya (local)  ")).toBe("Laya (local)");
    expect(() => validateProviderName("")).toThrow();
  });

  test("a key is printable ASCII, and a provider may want none", () => {
    expect(validateProviderKey("sk-live_1234")).toBe("sk-live_1234");
    expect(validateProviderKey(null)).toBe(null);
    expect(validateProviderKey("")).toBe(null);
    expect(() => validateProviderKey("sk live")).toThrow();
  });
});

describe("the provider, saved and read", () => {
  test("its key is sealed and never returned, and the change is in every workspace's audit log", async () => {
    f = await setup();
    const other = await createOrganization(f.db, f.owner.id, { name: "Beta" });
    const saved = await saveJevProvider({
      db: f.db,
      ...wrappers(),
      name: "Laya (local)",
      baseUrl: "http://127.0.0.1:8000",
      model: "multilingual",
      apiKey: "sk-live_9f2c",
      actor: { type: "person", id: f.owner.id },
    });
    expect(saved).toEqual({
      name: "Laya (local)",
      baseUrl: "http://127.0.0.1:8000",
      model: "multilingual",
      hasKey: true,
      keyHint: "9f2c",
      active: true,
      key: "sk-live_9f2c",
    });

    const [row] = await f.db.select().from(schema.jevProviders);
    expect(row).toMatchObject({
      name: "Laya (local)",
      baseUrl: "http://127.0.0.1:8000",
      keyHint: "9f2c",
      active: true,
    });
    expect(JSON.stringify(row)).not.toContain("sk-live");

    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "jev.provider_saved"));
    expect(audit.map((a) => a.orgId).sort()).toEqual([f.org.id, other.organization.id].sort());
    expect(JSON.stringify(audit)).not.toContain("sk-live");
  });

  test("one at a time: the one that was in use stops being it", async () => {
    f = await setup();
    const deps = { db: f.db, ...wrappers(), actor: { type: "person" as const, id: f.owner.id } };
    await saveJevProvider({ ...deps, name: "First", baseUrl: "http://a.internal", model: "m1" });
    await saveJevProvider({ ...deps, name: "Second", baseUrl: "http://b.internal", model: "m2" });
    const listed = await listJevProviders(f.db, deps.keyWrappers);
    expect(listed.map((p) => [p.name, p.active])).toEqual([
      ["Second", true],
      ["First", false],
    ]);

    await activateJevProvider({ db: f.db, name: "First", actor: { type: "person", id: f.owner.id } });
    const after = await listJevProviders(f.db, deps.keyWrappers);
    expect(after.find((p) => p.name === "First")?.active).toBe(true);
    expect(after.find((p) => p.name === "Second")?.active).toBe(false);
    expect((await activeJevProvider(f.db, deps.keyWrappers))?.name).toBe("First");

    await removeJevProvider({ db: f.db, name: "First", actor: { type: "person", id: f.owner.id } });
    expect((await listJevProviders(f.db, deps.keyWrappers)).map((p) => p.name)).toEqual(["Second"]);
  });

  test("the key is kept when a save leaves it out, and taken away when it is empty", async () => {
    f = await setup();
    const deps = { db: f.db, ...wrappers(), actor: { type: "person" as const, id: f.owner.id } };
    await saveJevProvider({
      ...deps,
      name: "Laya",
      baseUrl: "http://127.0.0.1:8000",
      model: "multilingual",
      apiKey: "sk-live_9f2c",
    });
    // The model changes and the key is not written again: the one already sealed stays.
    const kept = await saveJevProvider({
      ...deps,
      name: "Laya",
      baseUrl: "http://127.0.0.1:8000",
      model: "typed-decisions",
    });
    expect(kept).toMatchObject({ model: "typed-decisions", hasKey: true, keyHint: "9f2c", key: "sk-live_9f2c" });

    // An empty key is a provider that wants none.
    const cleared = await saveJevProvider({
      ...deps,
      name: "Laya",
      baseUrl: "http://127.0.0.1:8000",
      model: "typed-decisions",
      apiKey: "",
    });
    expect(cleared).toMatchObject({ hasKey: false, keyHint: null, key: null });
    const [row] = await f.db.select().from(schema.jevProviders);
    expect(row?.ciphertext).toBe(null);
  });
});

describe("the provider as the channel", () => {
  test("the call goes to its own address, with its model, and with its key only", async () => {
    f = await setup();
    const provider = fakeProvider();
    const key = createJevKey({
      db: f.db,
      ...wrappers(),
      provider: async () => ({
        baseURL: "http://127.0.0.1:8000",
        model: "multilingual",
        apiKey: null,
      }),
      fetch: provider.fetch,
      now: () => clock.now,
    });
    await key.ready();
    const answer = await callJev(key, {
      body: { model: "jev-latest", state: "ok", questions: { ok: { type: "noul" } } },
      timeoutMs: 2000,
      fetch: provider.fetch,
    });
    expect((answer as { answers: unknown }).answers).toEqual({ ok: { noul: 1 } });
    expect(provider.calls[0]?.url).toBe("http://127.0.0.1:8000/v1/systemone");
    // The provider's own model, not the one the caller wrote.
    expect(provider.calls[0]?.body.model).toBe("multilingual");
    // No key of its own: no authorization header at all.
    expect(provider.calls[0]?.auth).toBe(null);
  });

  test("with a key of its own, that key is the one that travels", async () => {
    f = await setup();
    const provider = fakeProvider();
    const key = createJevKey({
      db: f.db,
      ...wrappers(),
      provider: async () => ({
        baseURL: "https://decision.internal",
        model: "multilingual",
        apiKey: "sk-provider_9f2c",
      }),
      fetch: provider.fetch,
      now: () => clock.now,
    });
    await key.ready();
    await callJev(key, {
      body: { model: "jev-latest", state: "ok", questions: {} },
      timeoutMs: 2000,
      fetch: provider.fetch,
    });
    expect(provider.calls[0]?.url).toBe("https://decision.internal/v1/systemone");
    expect(provider.calls[0]?.auth).toBe("Bearer sk-provider_9f2c");
  });

  test("the key view says the provider is the channel, so no key is shown that is not used", async () => {
    f = await setup();
    const key = createJevKey({
      db: f.db,
      ...wrappers(),
      provider: async () => ({
        baseURL: "http://127.0.0.1:8000",
        model: "multilingual",
        apiKey: null,
      }),
      now: () => clock.now,
    });
    await key.ready();
    expect(await key.view()).toEqual({ source: "provider", via: "systemone", hint: null, state: "ok" });
  });

  test("the check is a real call: it says the address answers, or that the key is refused", async () => {
    f = await setup();
    const provider = fakeProvider();
    const saved = await saveJevProvider({
      db: f.db,
      ...wrappers(),
      name: "Laya",
      baseUrl: "http://127.0.0.1:8000",
      model: "multilingual",
      actor: { type: "person", id: f.owner.id },
    });
    expect(await checkJevProvider(saved, { fetch: provider.fetch })).toBe("ok");
    expect(provider.calls[0]?.url).toBe("http://127.0.0.1:8000/v1/systemone");
    expect(provider.calls[0]?.body.model).toBe("multilingual");

    const refused = fakeProvider(401);
    expect(await checkJevProvider(saved, { fetch: refused.fetch })).toBe("invalid");
  });
});

describe("images on a provider", () => {
  /** The channel is what this is about: the provider may or may not want a key of its own. */
  const onProvider = async (fetchImpl: typeof fetch) => {
    const key = createJevKey({
      db: f.db,
      ...wrappers(),
      provider: async () => ({ baseURL: "http://127.0.0.1:8000", model: "multilingual", apiKey: null }),
      fetch: fetchImpl,
      now: () => clock.now,
    });
    await key.ready();
    return key;
  };

  test("an image or a box is not asked of it: the screenshot path stays off, and nothing leaves", async () => {
    f = await setup();
    const provider = fakeProvider();
    const key = await onProvider(provider.fetch);
    // The engine reads this before it takes a screenshot, so its non-visual path runs instead.
    expect(jevVisionUsable()).toBe(false);
    const call = (body: Record<string, unknown>) =>
      callJev(key, { body: { model: "jev-latest", ...body }, timeoutMs: 2000, fetch: provider.fetch });
    await expect(call({ questions: {}, assets: { shot: { data: "AAA" } } })).rejects.toBeInstanceOf(
      ProviderNoVisionError,
    );
    await expect(call({ questions: { where: { type: "box" } } })).rejects.toBeInstanceOf(ProviderNoVisionError);
    expect(provider.calls).toEqual([]);
  });

  test("a call that looks at nothing is the one that travels, unchanged", async () => {
    f = await setup();
    const provider = fakeProvider();
    const key = await onProvider(provider.fetch);
    await callJev(key, {
      body: { model: "jev-latest", state: { screen: "chat" }, questions: { ok: { type: "noul" } } },
      timeoutMs: 2000,
      fetch: provider.fetch,
    });
    expect(provider.calls[0]?.body).toEqual({
      model: "multilingual",
      state: { screen: "chat" },
      questions: { ok: { type: "noul" } },
    });
  });

  test("once the provider is gone, images are TypeSafe's again", async () => {
    f = await setup();
    expect(jevVisionUsable()).toBe(true);
    setJevProvider({ baseURL: "http://127.0.0.1:8000", model: "multilingual", apiKey: null });
    expect(jevVisionUsable()).toBe(false);
    setJevProvider(null);
    expect(jevVisionUsable()).toBe(true);
  });
});

describe("an answer that says how sure it was, in the provider's own words", () => {
  /**
   * A real answer from the internal Laya gateway (ADR 0295): a Choice carries three confidence-like numbers, and
   * only `answer_confidence` is the share the pick actually got.
   */
  const ask = async (answers: Record<string, unknown>) => {
    f = await setup();
    const fetchImpl = (async () =>
      Response.json({
        model: "laya-rl-agent",
        answers,
        usage: { input_tokens: 341, output_tokens: 0 },
      })) as unknown as typeof globalThis.fetch;
    const key = createJevKey({
      db: f.db,
      ...wrappers(),
      provider: async () => ({ baseURL: "http://127.0.0.1:8000", model: "laya-rl-agent", apiKey: null }),
      fetch: fetchImpl,
      now: () => clock.now,
    });
    await key.ready();
    return callJev<{ answers: Record<string, Record<string, unknown>> }>(key, {
      body: { model: "jev-latest", state: { last: "hi" }, questions: {} },
      timeoutMs: 2000,
      fetch: fetchImpl,
    });
  };

  test("`answer_confidence` is the pick's probability, so it stands where `confidence` does", async () => {
    const answer = await ask({
      best_agent: {
        type: "choice",
        choice: "walter",
        confidence: 0.2126,
        answer_confidence: 0.6666,
        x_jev_confidence: 0.4999,
        probabilities: { walter: 0.6666, ana: 0.1873, none: 0.1461 },
      },
      // A noul answer's `confidence` is the other side of its `noul`, not a probability of its own: left alone.
      stop: { type: "noul", noul: 0.1757, confidence: 0.8243, answer_confidence: 0.8243 },
    });
    expect(answer.answers.best_agent?.confidence).toBe(0.6666);
    expect(answer.answers.best_agent?.probabilities).toEqual({ walter: 0.6666, ana: 0.1873, none: 0.1461 });
    expect(answer.answers.stop).toEqual({ type: "noul", noul: 0.1757, confidence: 0.8243, answer_confidence: 0.8243 });
  });

  test("TypeSafe's own answer, which has no such word, is handed over as it came", async () => {
    const answer = await ask({
      best_agent: { type: "choice", choice: "ana", confidence: 0.92, probabilities: { ana: 0.92, walter: 0.08 } },
    });
    expect(answer.answers.best_agent?.confidence).toBe(0.92);
  });
});
