import { beforeEach, describe, expect, test } from "bun:test";
import type { BrowserCaptchaApplyRequest, BrowserCaptchaKind } from "@agenteschat/adapters/machine-protocol";
import type { StreamSocket } from "../../runner/browser";
import {
  applyCaptcha,
  CAPTCHA_BINDING_MS,
  type CaptchaBridge,
  type CaptchaObservation,
  captchaFingerprint,
  detectCaptcha,
} from "../../runner/browser-captcha";

const TOKEN = "solution-artifact-not-for-output";
const USER_AGENT = "Mozilla/5.0 (fixture)";
const PAGE = "https://shop.example.com/checkout";

type Candidate = {
  kind: BrowserCaptchaKind;
  sitekey: string;
  action?: string;
  providerUrl?: string;
  applicable: boolean;
  cleared?: boolean;
  instance?: string;
  response?: { objectId?: string };
};
type Frame = { id: string; loaderId: string; url: string };
type Call = { method: string; params: Record<string, unknown> };

const candidates = new Map<string, Candidate[]>();
const fields = new Map<string, { nodeId: number; instance?: string }>();
const frames: Frame[] = [
  { id: "top", loaderId: "document-1", url: PAGE },
  { id: "provider", loaderId: "provider-document-1", url: "https://challenges.cloudflare.com/turnstile/v0/api" },
];

let page: CaptchaPage;
let now = 100_000;
let widgetObject = 500;
let widgetNode = 50;

class CaptchaPage implements StreamSocket {
  calls: Call[] = [];
  sentTokens: unknown[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    const call = JSON.parse(data) as Call & { id: number };
    this.calls.push(call);
    let result: Record<string, unknown> = {};
    switch (call.method) {
      case "Page.getFrameTree": {
        const make = (f: Frame): unknown => ({
          frame: { ...f, ...(f.id === "top" ? { childFrames: frames.slice(1).map(make) } : {}) },
        });
        result = { frameTree: make(frames[0] as Frame) };
        break;
      }
      case "Page.createIsolatedWorld":
        result = { executionContextId: 1 };
        break;
      case "Runtime.evaluate": {
        const expression = String(call.params.expression);
        if (expression === "navigator.userAgent") result = { result: { value: USER_AGENT } };
        else {
          const found = (candidates.get("top") ?? []).map((c) => ({
            ...c,
            response: c.response?.objectId ? { objectId: c.response.objectId } : undefined,
          }));
          result = { result: { value: { candidates: found, providerFrame: found.some((c) => !!c.providerUrl) } } };
        }
        break;
      }
      case "DOM.requestNode": {
        const objectId = String(call.params.objectId);
        const f = fields.get(objectId);
        result = { nodeId: f?.nodeId ?? 0 };
        break;
      }
      case "DOM.setAttributeValue": {
        const id = [...fields].find(([, f]) => f.nodeId === call.params.nodeId)?.[0];
        if (id) {
          const f = fields.get(id);
          if (f) f.instance = String(call.params.value);
        }
        result = {};
        break;
      }
      case "Runtime.callFunctionOn": {
        const id = String(call.params.objectId);
        const f = fields.get(id);
        const args = call.params.arguments as { value?: unknown }[] | undefined;
        this.sentTokens.push(args?.[0]?.value);
        result = { result: { value: !!f && f.instance === widgetInstance && args?.[0]?.value === TOKEN } };
        break;
      }
    }
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: call.id, result }) }));
  }
  close() {
    this.closed = true;
    this.onclose?.();
  }
}

let widgetInstance = "";
const bridge: CaptchaBridge = {
  open: () => ({
    wsUrl: "ws://127.0.0.1:9222/devtools/page/tab-1",
    connect: () => {
      queueMicrotask(() => page.onopen?.());
      return page;
    },
  }),
};

function candidate(kind: BrowserCaptchaKind = "turnstile"): Candidate {
  return {
    kind,
    sitekey: `${kind}-site-key`,
    ...(kind === "recaptcha_v3" ? { action: "checkout" } : {}),
    ...(kind === "turnstile"
      ? { providerUrl: frames[1]?.url }
      : kind === "recaptcha_v2"
        ? { providerUrl: "https://www.google.com/recaptcha/api2/anchor" }
        : kind === "hcaptcha_standard"
          ? { providerUrl: "https://newassets.hcaptcha.com/captcha/v1/checkbox" }
          : {}),
    applicable: true,
    cleared: false,
    response: { objectId: String(widgetObject) },
  };
}

function fixture(kind: BrowserCaptchaKind = "turnstile") {
  const c = candidate(kind);
  if (c.providerUrl && kind !== "turnstile" && frames[1]) frames[1] = { ...frames[1], url: c.providerUrl };
  candidates.set("top", [c]);
  fields.set(String(widgetObject), { nodeId: widgetNode });
}

async function observation(): Promise<CaptchaObservation> {
  const found = await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true, now: () => now });
  expect(found.status).toBe("detected");
  if (found.status !== "detected") throw new Error("not detected");
  widgetInstance = found.observation.descriptor.widget.id;
  const c = candidate(found.observation.descriptor.kind);
  c.instance = widgetInstance;
  candidates.set("top", [c]);
  return found.observation;
}

function request(o: CaptchaObservation, patch: Partial<BrowserCaptchaApplyRequest> = {}): BrowserCaptchaApplyRequest {
  return {
    attemptId: "attempt-1",
    expectedFingerprint: o.descriptor.widget.fingerprint,
    widgetId: o.descriptor.widget.id,
    token: TOKEN,
    userAgent: USER_AGENT,
    expiresAt: now + 60_000,
    ...patch,
  };
}

beforeEach(() => {
  now = 100_000;
  widgetObject = 500;
  widgetNode = 50;
  widgetInstance = "";
  candidates.clear();
  fields.clear();
  frames[0] = { id: "top", loaderId: "document-1", url: PAGE };
  frames[1] = {
    id: "provider",
    loaderId: "provider-document-1",
    url: "https://challenges.cloudflare.com/turnstile/v0/api",
  };
  page = new CaptchaPage("ws://127.0.0.1:9222/devtools/page/tab-1");
});

describe("structured CAPTCHA detection", () => {
  for (const kind of ["turnstile", "hcaptcha_standard", "recaptcha_v2", "recaptcha_v3"] as const) {
    test(`detects ${kind} from its live widget and bounds the descriptor`, async () => {
      fixture(kind);
      const found = await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true, now: () => now });
      expect(found.status).toBe("detected");
      if (found.status !== "detected") return;
      expect(found.observation.descriptor.kind).toBe(kind);
      expect(found.observation.descriptor.origin).toBe("https://shop.example.com");
      expect(found.observation.descriptor.widget.expiresAt).toBe(now + CAPTCHA_BINDING_MS);
      expect(found.observation.descriptor.widget.fingerprint).toHaveLength(64);
      expect(Buffer.byteLength(JSON.stringify(found.observation.descriptor))).toBeLessThan(4096);
      expect(JSON.stringify(found)).not.toContain(TOKEN);
    });
  }

  test("distinguishes no challenge, provider residue and several supported widgets", async () => {
    expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toEqual({ status: "none" });
    fixture();
    candidates.set("top", [{ ...candidate(), applicable: false }]);
    expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({
      status: "unsupported",
      kind: "turnstile",
    });
    fixture();
    const second = candidate("recaptcha_v3");
    second.response = { objectId: "501" };
    fields.set("501", { nodeId: 51 });
    candidates.set("top", [candidate(), second]);
    expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({
      status: "ambiguous",
      kind: "turnstile",
    });
  });

  test("a cross-origin frame or near-match host is not trusted as the live provider frame", async () => {
    fixture();
    frames[1] = { ...(frames[1] as Frame), url: "https://challenges.cloudflare.com.example.net/turnstile/v0/api" };
    expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({
      status: "unsupported",
      kind: "turnstile",
    });
    frames[1] = { ...(frames[1] as Frame), url: "https://other.example.net/turnstile/v0/api" };
    expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({
      status: "unsupported",
      kind: "turnstile",
    });
  });
});

test("application writes only the marked live response field and never returns its text", async () => {
  fixture();
  const o = await observation();
  const result = await applyCaptcha({ bridge, observation: o, request: request(o) });
  expect(result).toEqual({ status: "applied" });
  expect(JSON.stringify(result)).not.toContain(TOKEN);
  expect(JSON.stringify(result)).not.toContain(USER_AGENT);
  expect(page.sentTokens).toEqual([TOKEN]);
  expect(page.closed).toBe(true);
});

test("changed tab, document, origin, sitekey, widget and user agent refuse without leaking the artifact", async () => {
  const cases: { reason: "document" | "origin" | "sitekey" | "widget"; change: (o: CaptchaObservation) => void }[] = [
    {
      reason: "document",
      change: () => {
        frames[0] = { ...(frames[0] as Frame), loaderId: "document-2" };
      },
    },
    {
      reason: "origin",
      change: () => {
        frames[0] = { ...(frames[0] as Frame), url: "https://other.example.com/checkout" };
      },
    },
    {
      reason: "sitekey",
      change: () => {
        const c = candidate();
        c.sitekey = "another-site-key";
        c.instance = widgetInstance;
        candidates.set("top", [c]);
      },
    },
    {
      reason: "widget",
      change: () => {
        const c = candidate();
        c.instance = "another-widget";
        candidates.set("top", [c]);
      },
    },
  ];
  for (const c of cases) {
    fixture();
    const o = await observation();
    c.change(o);
    expect(await applyCaptcha({ bridge, observation: o, request: request(o) })).toEqual({
      status: "stale",
      reason: c.reason,
    });
  }
  fixture();
  const o = await observation();
  expect(await applyCaptcha({ bridge, observation: o, request: request(o, { userAgent: "different-agent" }) })).toEqual(
    { status: "refused", reason: "user_agent" },
  );
});

test("the fingerprint binds both the structured challenge and its random instance, not the token", () => {
  const base = { kind: "turnstile" as const, origin: "https://shop.example.com", pageUrl: PAGE, sitekey: "site-key" };
  expect(captchaFingerprint(base, "widget-1")).not.toBe(captchaFingerprint(base, "widget-2"));
  expect(captchaFingerprint(base, "widget-1")).not.toBe(
    captchaFingerprint({ ...base, sitekey: "other-site-key" }, "widget-1"),
  );
  expect(captchaFingerprint(base, "widget-1")).toHaveLength(64);
  expect(JSON.stringify(captchaFingerprint(base, "widget-1"))).not.toContain(TOKEN);
});

test("two detections of the same challenge receive different instance fingerprints", async () => {
  fixture();
  const first = await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true });
  fixture();
  const second = await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true });
  expect(first.status).toBe("detected");
  expect(second.status).toBe("detected");
  if (first.status !== "detected" || second.status !== "detected") return;
  expect(first.observation.descriptor.widget.id).not.toBe(second.observation.descriptor.widget.id);
  expect(first.observation.descriptor.widget.fingerprint).not.toBe(second.observation.descriptor.widget.fingerprint);
});

test("a hidden response field with a cleared provider frame is cleared, while a visible challenge remains detected", async () => {
  fixture();
  candidates.set("top", [{ ...candidate(), applicable: false, cleared: true, providerUrl: undefined }]);
  expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toEqual({ status: "cleared" });
  fixture();
  expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({ status: "detected" });
});

test("a unique document-level response field belongs to the live widget; several are ambiguous", async () => {
  fixture("recaptcha_v2");
  expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({ status: "detected" });
  fixture("recaptcha_v2");
  const first = candidate("recaptcha_v2");
  const second = candidate("recaptcha_v2");
  second.response = { objectId: "501" };
  fields.set("501", { nodeId: 51 });
  candidates.set("top", [first, second]);
  expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({
    status: "ambiguous",
    kind: "recaptcha_v2",
  });
});
