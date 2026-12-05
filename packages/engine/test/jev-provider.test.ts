import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  callJev,
  createJevKey,
  createLocalKeyWrapper,
  type JevTarget,
  jevTargetOf,
  listJevModels,
  parseJevModels,
} from "../src";
import { type Fixture, SECRET, setup } from "./fixtures";

/*
 * Jev at a provider the owner chose (ADR 0073 §11): OpenCode, Command Code, Cloudflare's Workers AI, an address of
 * their own. The bodies below are shaped like the providers' own answers and lists (read 2026-12-04).
 */

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const target = (t: Partial<JevTarget> & Pick<JevTarget, "provider">): JevTarget => ({
  baseURL: null,
  model: null,
  visionModel: null,
  inputPrice: null,
  ...t,
});

type Call = { url: string; headers: Headers; body: Record<string, unknown> };

/** A fake provider: records each call and answers with `answer(call)`. */
function provider(answer: (c: Call) => { status?: number; body: unknown } = () => ({ body: ok() })) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const call = { url, headers: new Headers(init.headers), body: JSON.parse(String(init.body ?? "{}")) };
    calls.push(call);
    const a = answer(call);
    return Response.json(a.body, { status: a.status ?? 200 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const ok = (usage: Record<string, unknown> = { input_tokens: 1000 }) => ({
  model: "jev-1.14",
  answers: { ok: { noul: 0.9 } },
  usage,
});

const question = { ok: { type: "noul", instructions: "Is it ok?" } };
const net = { allowPrivate: false, resolveHost: async () => ["93.184.216.34"] };

describe("the providers' model lists", () => {
  test("OpenCode's list: only its decision models, with what they read and their price", () => {
    const models = parseJevModels({
      object: "list",
      data: [
        { id: "big-pickle", type: "chat", name: "Big Pickle" },
        {
          id: "jev-1.14",
          type: "decision",
          name: "Jev 1.14",
          modalities: { input: ["text", "image/png"], output: ["decision"] },
          cost: { text: { input: { price: 0.042 }, output: { price: 0 } } },
        },
        { id: "gemini-decision-1", type: "decision", name: "Gemini Decision 1", modalities: { input: ["text"] } },
      ],
    });
    expect(models).toEqual([
      { id: "jev-1.14", label: "Jev 1.14", images: true, inputPrice: 0.042 },
      { id: "gemini-decision-1", label: "Gemini Decision 1" },
    ]);
  });

  test("OpenRouter's list: decisions by their output, prices per token turned per million", () => {
    const models = parseJevModels({
      data: [
        {
          id: "cloudflare/clef-flash",
          name: "Cloudflare: Clef Flash",
          architecture: {
            modality: "text+image->decisions",
            input_modalities: ["text", "image"],
            output_modalities: ["decisions"],
          },
          pricing: { prompt: "0.000000038" },
        },
        { id: "openai/gpt-6-luna", architecture: { output_modalities: ["text"] }, pricing: { prompt: "0.000001" } },
      ],
    });
    expect(models).toEqual([
      { id: "cloudflare/clef-flash", label: "Cloudflare: Clef Flash", images: true, inputPrice: 0.038 },
    ]);
  });

  test("a list that marks nothing is all decision models; junk ids are left out", () => {
    expect(parseJevModels({ data: [{ id: "jev-latest" }, { id: "bad id with spaces" }, { id: 7 }] })).toEqual([
      { id: "jev-latest" },
    ]);
  });

  test("a public list is read without the key; one that needs the key isn't read without it", async () => {
    const p = provider(() => ({ body: { data: [{ id: "jev-1.13-free", type: "decision" }] } }));
    expect(await listJevModels(target({ provider: "opencode" }), null, p.fetch)).toEqual({
      models: [{ id: "jev-1.13-free" }],
      listed: true,
    });
    expect(p.calls[0]?.url).toBe("https://opencode.ai/zen/v1/models");
    expect(p.calls[0]?.headers.get("authorization")).toBeNull();
    expect(await listJevModels(target({ provider: "other", baseURL: "https://gw.test/v1" }), null, p.fetch)).toEqual({
      models: [],
      listed: false,
    });
    expect(p.calls).toHaveLength(1);
  });

  test("Command Code and Cloudflare offer their known decision models, read from no list", async () => {
    const p = provider();
    const cc = await listJevModels(target({ provider: "commandcode" }), null, p.fetch);
    expect(cc.models.map((m) => m.id)).toEqual(["typesafe/jev", "typesafe/jev-1.14.0"]);
    const cf = await listJevModels(target({ provider: "cloudflare" }), null, p.fetch);
    expect(cf.models.map((m) => m.id)).toEqual([
      "@cf/cloudflare/clef-flash",
      "@cf/cloudflare/clef",
      "@cf/cloudflare/clef-omni",
    ]);
    expect(p.calls).toHaveLength(0);
  });

  test("a list that fails says so, and the owner types the id", async () => {
    const p = provider(() => ({ status: 401, body: {} }));
    expect(await listJevModels(target({ provider: "other", baseURL: "https://gw.test/v1" }), "k", p.fetch)).toEqual({
      models: [],
      listed: false,
      status: 401,
    });
  });
});

describe("the target an owner chose", () => {
  test("a typed address is the API's base, a pasted /systemone left out", async () => {
    const t = await jevTargetOf(
      { provider: "other", baseURL: "https://gw.test/v1/systemone/", model: "jev-1.14" },
      net,
    );
    expect(t).toEqual(target({ provider: "other", baseURL: "https://gw.test/v1", model: "jev-1.14" }));
  });

  test("without private addresses, http and private hosts are refused; with them, allowed", async () => {
    const refused = (baseURL: string, resolve = net.resolveHost) =>
      jevTargetOf({ provider: "other", baseURL, model: "m" }, { allowPrivate: false, resolveHost: resolve }).then(
        () => null,
        (e: { code?: string }) => e.code,
      );
    expect(await refused("http://gw.test/v1")).toBe("jev_endpoint_invalid");
    expect(await refused("https://gw.test/v1", async () => ["10.0.0.5"])).toBe("jev_endpoint_invalid");
    const local = await jevTargetOf(
      { provider: "other", baseURL: "http://localhost:8080/v1", model: "m" },
      { allowPrivate: true },
    );
    expect(local.baseURL).toBe("http://localhost:8080/v1");
  });

  test("Cloudflare takes the account id; every provider but TypeSafe and OpenRouter needs a model", async () => {
    const cf = await jevTargetOf(
      { provider: "cloudflare", accountId: "0123456789ABCDEF0123456789abcdef", model: "@cf/cloudflare/clef" },
      net,
    );
    expect(cf.baseURL).toBe("https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai");
    const code = (input: Parameters<typeof jevTargetOf>[0]) =>
      jevTargetOf(input, net).then(
        () => null,
        (e: { code?: string }) => e.code,
      );
    expect(await code({ provider: "cloudflare", accountId: "nope", model: "m" })).toBe("jev_endpoint_invalid");
    expect(await code({ provider: "opencode" })).toBe("jev_model_invalid");
    expect(await code({ provider: "opencode", model: "jev 1.14" })).toBe("jev_model_invalid");
    expect(await code({ provider: "opencode", model: "jev-1.14", inputPrice: -1 })).toBe("jev_price_invalid");
    expect(await code({ provider: "openrouter" })).toBeNull();
  });
});

/** A live call as the router makes them, through a key source that names its target. */
const live = (t: JevTarget, fetch: typeof globalThis.fetch, vision = false) =>
  callJev<{ model: string; answers: unknown; usage: { cost: number } }>(
    { key: async () => "the_key_1234", report: () => {}, usable: () => true, target: () => t },
    {
      body: { model: vision ? "jev-preview" : "jev-latest", state: "ok", questions: question },
      timeoutMs: 2000,
      fetch,
      vision,
    },
  );

describe("calls at another provider", () => {
  test("OpenCode: its System One address, its model, the session its gateway asks for", async () => {
    const p = provider();
    await live(target({ provider: "opencode", model: "jev-1.13-free" }), p.fetch);
    const call = p.calls[0] as Call;
    expect(call.url).toBe("https://opencode.ai/inference/systemone/v1/systemone");
    expect(call.body.model).toBe("jev-1.13-free");
    expect(call.headers.get("authorization")).toBe("Bearer the_key_1234");
    expect(call.headers.get("x-opencode-session")).toBeTruthy();
    expect(call.headers.get("user-agent")).toStartWith("agentes.chat/");
  });

  test("Command Code and an address of the owner's own: {base}/systemone", async () => {
    const p = provider();
    await live(target({ provider: "commandcode", model: "jev-1.14" }), p.fetch);
    await live(target({ provider: "other", baseURL: "https://gw.test/v1", model: "jev-1.14" }), p.fetch);
    expect(p.calls.map((c) => c.url)).toEqual([
      "https://api.commandcode.ai/provider/v1/systemone",
      "https://gw.test/v1/systemone",
    ]);
    expect(p.calls[0]?.headers.get("x-opencode-session")).toBeNull();
  });

  test("Cloudflare: the model in the address, its short name in the body, the answer unwrapped", async () => {
    const p = provider(() => ({ body: { result: ok(), success: true, errors: [], messages: [] } }));
    const t = target({
      provider: "cloudflare",
      baseURL: "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai",
      model: "@cf/cloudflare/clef-flash",
      inputPrice: 0.038,
    });
    const answer = await live(t, p.fetch);
    expect(p.calls[0]?.url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/run/@cf/cloudflare/clef-flash",
    );
    expect(p.calls[0]?.body.model).toBe("clef-flash");
    expect(answer.answers).toEqual({ ok: { noul: 0.9 } });
  });

  test("Cloudflare's refusals read like the others: a bad token is a key not accepted", async () => {
    let reported: string | undefined;
    const p = provider(() => ({
      status: 401,
      body: { result: null, success: false, errors: [{ code: 10000, message: "Authentication error" }] },
    }));
    const t = target({
      provider: "cloudflare",
      baseURL: "https://api.cloudflare.com/client/v4/accounts/x/ai",
      model: "@cf/cloudflare/clef",
    });
    await expect(
      callJev(
        { key: async () => "k", report: (s) => (reported = s), usable: () => true, target: () => t },
        {
          body: { model: "jev-latest", state: "ok", questions: question },
          timeoutMs: 2000,
          fetch: p.fetch,
        },
      ),
    ).rejects.toThrow("Cloudflare answered 401");
    expect(reported).toBe("invalid");
  });

  test("an answer missing a question's is a failure, never a confident no", async () => {
    let reported: string | undefined;
    const p = provider(() => ({ body: { answers: {}, usage: {} } }));
    const t = target({ provider: "opencode", model: "jev-1.14" });
    await expect(
      callJev(
        { key: async () => "k", report: (s) => (reported = s), usable: () => true, target: () => t },
        {
          body: { model: "jev-latest", state: "ok", questions: question },
          timeoutMs: 2000,
          fetch: p.fetch,
        },
      ),
    ).rejects.toThrow("without every question's answer");
    expect(reported).toBe("down");
  });

  test("the cost: the provider's own, else the owner's price, else none (unpriced)", async () => {
    const reported = provider(() => ({ body: ok({ input_tokens: 1000, cost: 0.5 }) }));
    expect((await live(target({ provider: "opencode", model: "m", inputPrice: 1 }), reported.fetch)).usage.cost).toBe(
      0.5,
    );
    const priced = provider(() => ({ body: ok({ input_tokens: 1_000_000 }) }));
    expect((await live(target({ provider: "opencode", model: "m", inputPrice: 0.042 }), priced.fetch)).usage.cost).toBe(
      0.042,
    );
    expect((await live(target({ provider: "opencode", model: "m" }), priced.fetch)).usage.cost).toBe(0);
  });

  test("images go to the vision model chosen; with none, the next step decides and nothing is called", async () => {
    const p = provider();
    await live(target({ provider: "opencode", model: "jev-1.13-free", visionModel: "jev-1.14" }), p.fetch, true);
    expect(p.calls[0]?.body.model).toBe("jev-1.14");
    await expect(live(target({ provider: "opencode", model: "jev-1.13-free" }), p.fetch, true)).rejects.toThrow(
      "no model for this request",
    );
    expect(p.calls).toHaveLength(1);
  });

  test("OpenRouter with another decision model: sent as chosen, named as it answered", async () => {
    const p = provider(() => ({ body: { ...ok(), model: "cloudflare/clef-flash" } }));
    const answer = await live(target({ provider: "openrouter", model: "cloudflare/clef-flash" }), p.fetch);
    expect(p.calls[0]?.url).toBe("https://openrouter.ai/api/alpha/decisions");
    expect(p.calls[0]?.body.model).toBe("cloudflare/clef-flash");
    expect(answer.model).toBe("cloudflare/clef-flash");
  });
});

describe("the installation's key at another provider", () => {
  const key = (fetch: typeof globalThis.fetch) => {
    const keyWrapper = createLocalKeyWrapper(SECRET);
    return createJevKey({ db: (f as Fixture).db, keyWrapper, keyWrappers: [keyWrapper], fetch });
  };

  test("saved with its target, checked there, and read back after a restart", async () => {
    f = await setup();
    const p = provider();
    const jev = key(p.fetch);
    await jev.ready();
    const t = target({ provider: "opencode-go", model: "jev-1.14", inputPrice: 0.042 });
    const view = await jev.save("oc_go_key_5678", f.owner.id, undefined, t);
    expect(view).toMatchObject({ source: "settings", hint: "5678", state: "ok", target: t });
    expect(p.calls[0]?.url).toBe("https://opencode.ai/inference/go/systemone/v1/systemone");
    expect(p.calls[0]?.body.model).toBe("jev-1.14");
    const [row] = await f.db.select().from(schema.instanceSecrets).where(eq(schema.instanceSecrets.name, "typesafe"));
    expect(row?.options).toEqual({ jev: t });
    const restarted = key(p.fetch);
    await restarted.ready();
    expect(restarted.target()).toEqual(t);
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "jev.key_saved"));
    expect(audit[0]?.details).toMatchObject({ via: "opencode-go", model: "jev-1.14" });
  });

  test("a model the provider doesn't serve is never stored, with its words", async () => {
    f = await setup();
    const p = provider(() => ({
      status: 404,
      body: { error: { type: "NotFound", message: "Model jev-9 not found" } },
    }));
    const jev = key(p.fetch);
    await jev.ready();
    const saving = jev.save("cc_key_1234", f.owner.id, undefined, target({ provider: "commandcode", model: "jev-9" }));
    await expect(saving).rejects.toMatchObject({ code: "jev_model_refused" });
    await expect(saving).rejects.toThrow("Model jev-9 not found");
    expect((await jev.view()).source).toBeNull();
  });

  test("another model on the same key and provider, checked first", async () => {
    f = await setup();
    const p = provider();
    const jev = key(p.fetch);
    await jev.ready();
    await jev.save("oc_key_1234", f.owner.id, undefined, target({ provider: "opencode", model: "jev-1.13-free" }));
    const view = await jev.setModels(f.owner.id, { model: "jev-1.14", visionModel: "jev-1.14", inputPrice: 0.042 });
    expect(view.target).toEqual(
      target({ provider: "opencode", model: "jev-1.14", visionModel: "jev-1.14", inputPrice: 0.042 }),
    );
    expect(p.calls.map((c) => c.body.model)).toEqual(["jev-1.13-free", "jev-1.14"]);
    expect(p.calls[1]?.headers.get("authorization")).toBe("Bearer oc_key_1234");
  });

  test("a key saved the old way keeps no target, and calls as before", async () => {
    f = await setup();
    const p = provider();
    const jev = key(p.fetch);
    await jev.ready();
    await jev.save("ts_live_key_1234", f.owner.id);
    const [row] = await f.db.select().from(schema.instanceSecrets).where(eq(schema.instanceSecrets.name, "typesafe"));
    expect(row?.options).toBeNull();
    expect(p.calls[0]?.url).toBe("https://api.typesafe.ai/v1/systemone");
  });
});
