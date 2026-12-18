import { createHash, randomUUID } from "node:crypto";
import {
  type BrowserCaptchaApplyRequest,
  type BrowserCaptchaDescriptor,
  type BrowserCaptchaKind,
  isObject,
  type MachineReplies,
} from "@agenteschat/adapters/machine-protocol";
import type { StreamSocket } from "./browser";
import { type Cdp, openCdp } from "./browser-layout";

export const CAPTCHA_BINDING_MS = 90_000;
const BRIDGE_MS = 8_000;
const MAX_FRAMES = 64;
const INSTANCE_ATTRIBUTE = "data-agentes-captcha-instance";

export interface CaptchaBridge {
  open(
    targetId: string,
    signal?: AbortSignal,
  ): { wsUrl: string; connect: (url: string) => StreamSocket; signal?: AbortSignal };
}

/** Everything needed to find the same widget again on a new private DevTools connection. */
export interface CaptchaObservation {
  targetId: string;
  documentLoaderId: string;
  providerFrameId: string | null;
  providerLoaderId: string | null;
  descriptor: BrowserCaptchaDescriptor;
}

interface Frame {
  id: string;
  loaderId: string;
  url: string;
}

interface Candidate {
  kind: BrowserCaptchaKind;
  sitekey: string;
  action?: string;
  providerUrl?: string;
  applicable: boolean;
  cleared: boolean;
  instance?: string;
  response?: { objectId?: string };
}

/**
 * The top document owns the provider's hidden response field. Its live provider frame is evidence of a visible
 * standard challenge; merely loading a provider script or having a provider-like class is not. ReCAPTCHA v3 is
 * recognized only by an explicit render key, action and structured response field.
 */
const DISCOVER_SCRIPT = String.raw`(() => {
  const text = (v, max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : '';
  const provider = (raw) => {
    try {
      const u = new URL(raw);
      const host = u.hostname.toLowerCase();
      if ((host === 'hcaptcha.com' || host.endsWith('.hcaptcha.com')) && u.pathname.startsWith('/captcha/')) return 'hcaptcha_standard';
      if (/(^|\.)google\.[a-z.]+$/.test(host) || host === 'recaptcha.net' || host.endsWith('.recaptcha.net')) {
        if (u.pathname.includes('/recaptcha/') && u.pathname.endsWith('/anchor')) return 'recaptcha_v2';
      }
      if (host === 'challenges.cloudflare.com' && /turnstile|challenge-platform/.test(u.pathname)) return 'turnstile';
    } catch {}
    return null;
  };
  const shown = (e) => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return r.width >= 16 && r.height >= 16 && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
  };
  const roots = [...document.querySelectorAll('[data-sitekey]')].slice(0, 32);
  const out = [];
  let providerFrame = false;
  for (const frame of document.querySelectorAll('iframe')) if (provider(frame.src)) providerFrame = true;
  for (const root of roots) {
    const hcaptcha = root.classList.contains('h-captcha');
    const turnstile = root.classList.contains('cf-turnstile');
    const recaptcha = root.classList.contains('g-recaptcha');
    if (!hcaptcha && !turnstile && !recaptcha) continue;
    const sitekey = text(root.getAttribute('data-sitekey'), 512);
    if (!sitekey) continue;
    let kind = hcaptcha ? 'hcaptcha_standard' : turnstile ? 'turnstile' : 'recaptcha_v2';
    const action = text(root.getAttribute('data-action'), 128);
    if (recaptcha && action) {
      const v3 = [...document.querySelectorAll('script[src]')].some((s) => {
        try {
          const u = new URL(s.src);
          return u.pathname.endsWith('/recaptcha/api.js') && u.searchParams.get('render') === sitekey;
        } catch { return false; }
      });
      if (v3) kind = 'recaptcha_v3';
    }
    const name = hcaptcha ? 'h-captcha-response' : turnstile ? 'cf-turnstile-response' : 'g-recaptcha-response';
    const owned = root.querySelector('textarea[name="' + name + '"],input[name="' + name + '"]');
    // Providers may put the response field beside the widget in the same form, not under its data-sitekey element.
    const form = root.closest('form');
    // Outside the widget root, only one same-kind response field in its form may be associated with this widget.
    const scope = form || document;
    const associated = owned ? [] : [...scope.querySelectorAll('textarea[name="' + name + '"],input[name="' + name + '"]')].slice(0, 8);
    const response = owned || (associated.length === 1 ? associated[0] : null);
    let providerUrl;
    if (kind !== 'recaptcha_v3') {
      for (const frame of root.querySelectorAll('iframe')) {
        if (shown(frame) && provider(frame.src) === (recaptcha ? 'recaptcha_v2' : kind)) {
          providerUrl = frame.src;
          break;
        }
      }
    }
    out.push({
      kind, sitekey, action: action || undefined, providerUrl,
      applicable: !!response && (kind === 'recaptcha_v3' || !!providerUrl),
      cleared: associated.length === 1 && kind !== 'recaptcha_v3' && !providerUrl,
      instance: response && response.getAttribute('data-agentes-captcha-instance') || undefined,
      response,
    });
  }
  return { candidates: out.slice(0, 32), providerFrame };
})()`;

const WRITE_RESPONSE = `function(token) {
  if (!this || !/^(TEXTAREA|INPUT)$/.test(this.tagName) || !this.isConnected) return false;
  const proto = this.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(this, token);
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return this.isConnected && this.value === token;
}`;

export function captchaFingerprint(d: Omit<BrowserCaptchaDescriptor, "widget">, widgetId: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ version: 1, ...d, widgetId }))
    .digest("hex");
}

function flatten(raw: unknown): Frame[] {
  const out: Frame[] = [];
  const walk = (node: unknown) => {
    const f = isObject(node) && isObject(node.frame) ? node.frame : null;
    if (f && typeof f.id === "string" && typeof f.loaderId === "string" && typeof f.url === "string") {
      out.push({ id: f.id, loaderId: f.loaderId, url: f.url });
      for (const child of Array.isArray(f.childFrames) ? f.childFrames : []) walk(child);
    }
  };
  walk(isObject(raw) ? raw.frameTree : null);
  return out.slice(0, MAX_FRAMES);
}

function origin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

function frameAddress(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return u.href;
  } catch {
    return "";
  }
}

function candidate(raw: unknown): Candidate | null {
  if (!isObject(raw)) return null;
  if (
    raw.kind !== "hcaptcha_standard" &&
    raw.kind !== "recaptcha_v2" &&
    raw.kind !== "recaptcha_v3" &&
    raw.kind !== "turnstile"
  ) {
    return null;
  }
  if (typeof raw.sitekey !== "string" || raw.sitekey.length < 1 || raw.sitekey.length > 512) return null;
  return {
    kind: raw.kind,
    sitekey: raw.sitekey,
    ...(typeof raw.action === "string" && raw.action.length <= 128 ? { action: raw.action } : {}),
    ...(typeof raw.providerUrl === "string" ? { providerUrl: raw.providerUrl } : {}),
    applicable: raw.applicable === true,
    cleared: raw.cleared === true,
    ...(typeof raw.instance === "string" && raw.instance.length <= 64 ? { instance: raw.instance } : {}),
    ...(isObject(raw.response) && typeof raw.response.objectId === "string"
      ? { response: { objectId: raw.response.objectId } }
      : {}),
  };
}

async function discover(page: Cdp, frameId: string): Promise<{ candidates: Candidate[]; providerFrame: boolean }> {
  const world = await page.call("Page.createIsolatedWorld", {
    frameId,
    worldName: "agentes-captcha-reader",
    grantUniveralAccess: false,
  });
  if (typeof world.executionContextId !== "number") return { candidates: [], providerFrame: false };
  const read = await page.call("Runtime.evaluate", {
    expression: DISCOVER_SCRIPT,
    contextId: world.executionContextId,
    returnByValue: true,
  });
  const result = isObject(read.result) && isObject(read.result.value) ? read.result.value : null;
  return {
    candidates: Array.isArray(result?.candidates)
      ? result.candidates.map(candidate).filter((c): c is Candidate => c !== null)
      : [],
    providerFrame: result?.providerFrame === true,
  };
}

function providerFrame(frames: Frame[], c: Candidate): Frame | null {
  if (!c.providerUrl) return null;
  const wanted = frameAddress(c.providerUrl);
  return frames.find((f) => frameAddress(f.url) === wanted) ?? null;
}

function challenge(c: Candidate, top: Frame, now: number): BrowserCaptchaDescriptor {
  const base = {
    kind: c.kind,
    origin: origin(top.url) as string,
    pageUrl: top.url,
    sitekey: c.sitekey,
    ...(c.kind === "recaptcha_v3" && c.action ? { action: c.action } : {}),
  };
  const descriptor: BrowserCaptchaDescriptor = {
    ...base,
    widget: { id: "", fingerprint: "", expiresAt: now + CAPTCHA_BINDING_MS },
  };
  descriptor.widget.id = randomUUID();
  descriptor.widget.fingerprint = captchaFingerprint(base, descriptor.widget.id);
  return descriptor;
}

/** The live provider frame and its top-document response field, never a screenshot or page text classification. */
export async function detectCaptcha(o: {
  bridge: CaptchaBridge;
  targetId: string;
  allowed: (url: string) => boolean;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<
  | Exclude<MachineReplies["browser.captcha.detect"], { status: "detected" }>
  | { status: "detected"; observation: CaptchaObservation }
> {
  const timeout = AbortSignal.timeout(BRIDGE_MS);
  let page: Cdp | null = null;
  try {
    const endpoint = o.bridge.open(o.targetId, o.signal ? AbortSignal.any([o.signal, timeout]) : timeout);
    page = await openCdp(endpoint.wsUrl, endpoint.connect, endpoint.signal ?? timeout);
    const frames = flatten(await page.call("Page.getFrameTree"));
    const top = frames[0];
    if (!top || !origin(top.url) || !o.allowed(top.url)) return { status: "none" };
    const found = await discover(page, top.id);
    const applicable = found.candidates.filter((c) => {
      if (c.kind === "recaptcha_v3") return c.applicable && !!c.action;
      // A hidden field from an already-cleared widget is not another active challenge.
      return c.applicable && !!c.providerUrl && !!providerFrame(frames, c);
    });
    if (applicable.length > 1) return { status: "ambiguous", kind: applicable[0]?.kind };
    if (applicable.length === 0) {
      if (found.candidates.some((c) => c.cleared)) return { status: "cleared" };
      if (found.candidates.length > 0) {
        const kinds = new Set(found.candidates.map((c) => c.kind));
        return { status: "unsupported", ...(kinds.size === 1 ? { kind: found.candidates[0]?.kind } : {}) };
      }
      return found.providerFrame ? { status: "unsupported", kind: "unknown" } : { status: "none" };
    }
    const c = applicable[0] as Candidate;
    if (!c.response?.objectId) return { status: "unsupported", kind: c.kind };
    const descriptor = challenge(c, top, (o.now ?? Date.now)());
    const field = await page.call("DOM.requestNode", { objectId: c.response.objectId });
    if (typeof field.nodeId !== "number" || field.nodeId <= 0) return { status: "unsupported", kind: c.kind };
    await page.call("DOM.setAttributeValue", {
      nodeId: field.nodeId,
      name: INSTANCE_ATTRIBUTE,
      value: descriptor.widget.id,
    });
    const live = providerFrame(frames, c);
    return {
      status: "detected",
      observation: {
        targetId: o.targetId,
        documentLoaderId: top.loaderId,
        providerFrameId: live?.id ?? null,
        providerLoaderId: live?.loaderId ?? null,
        descriptor,
      },
    };
  } catch {
    return { status: "unsupported", kind: "unknown" };
  } finally {
    page?.close();
  }
}

async function userAgentMatches(page: Cdp, frameId: string, expected?: string): Promise<boolean> {
  // Without a provider user agent, the browser's own identity remains untouched.
  if (expected === undefined) return true;
  const world = await page.call("Page.createIsolatedWorld", {
    frameId,
    worldName: "agentes-captcha-user-agent-check",
    grantUniveralAccess: false,
  });
  if (typeof world.executionContextId !== "number") return false;
  const read = await page.call("Runtime.evaluate", {
    expression: "navigator.userAgent",
    contextId: world.executionContextId,
    returnByValue: true,
  });
  return isObject(read.result) && read.result.value === expected;
}

/** Refills only the marked live field. A boolean result proves the write without returning the solution string. */
export async function applyCaptcha(o: {
  bridge: CaptchaBridge;
  observation: CaptchaObservation;
  request: BrowserCaptchaApplyRequest;
  signal?: AbortSignal;
}): Promise<MachineReplies["browser.captcha.apply"]> {
  const timeout = AbortSignal.timeout(BRIDGE_MS);
  let page: Cdp | null = null;
  try {
    const endpoint = o.bridge.open(o.observation.targetId, o.signal ? AbortSignal.any([o.signal, timeout]) : timeout);
    page = await openCdp(endpoint.wsUrl, endpoint.connect, endpoint.signal ?? timeout);
    const frames = flatten(await page.call("Page.getFrameTree"));
    const top = frames[0];
    const d = o.observation.descriptor;
    if (!top || top.loaderId !== o.observation.documentLoaderId) return { status: "stale", reason: "document" };
    if (top.url !== d.pageUrl || origin(top.url) !== d.origin) return { status: "stale", reason: "origin" };
    const provider = o.observation.providerFrameId ? frames.find((f) => f.id === o.observation.providerFrameId) : null;
    if (o.observation.providerFrameId && (!provider || provider.loaderId !== o.observation.providerLoaderId)) {
      return { status: "stale", reason: "document" };
    }
    const found = await discover(page, top.id);
    const matching = found.candidates.filter((c) => c.instance === d.widget.id);
    if (matching.length !== 1) return { status: "stale", reason: "widget" };
    const c = matching[0] as Candidate;
    if (c.sitekey !== d.sitekey) return { status: "stale", reason: "sitekey" };
    if (c.kind !== d.kind || c.action !== d.action || !c.applicable || !c.response?.objectId) {
      return { status: "stale", reason: "widget" };
    }
    if (d.kind !== "recaptcha_v3" && providerFrame(frames, c)?.id !== o.observation.providerFrameId) {
      return { status: "stale", reason: "widget" };
    }
    if (!(await userAgentMatches(page, top.id, o.request.userAgent))) {
      return { status: "refused", reason: "user_agent" };
    }
    const written = await page.call("Runtime.callFunctionOn", {
      objectId: c.response.objectId,
      functionDeclaration: WRITE_RESPONSE,
      arguments: [{ value: o.request.token }],
      returnByValue: true,
      userGesture: false,
    });
    if (isObject(written.result) && written.result.value === true) return { status: "applied" };
    return { status: "refused", reason: "widget" };
  } catch {
    return { status: "refused", reason: "unavailable" };
  } finally {
    page?.close();
  }
}
