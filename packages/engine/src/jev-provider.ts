import type { schema } from "@agenteschat/db";
import { endpointHeaders } from "@agenteschat/providers";
import { ValidationError } from "./errors";
import { assertPublicHttpsUrl, type ResolveHost } from "./net-guard";

/**
 * Who serves Jev's decisions (ADR 0073 §11). Jev speaks TypeSafe's System One API (`state`, typed `questions`,
 * `answers`), and other providers serve the same API: OpenCode's Zen and Go (`…/systemone/v1`), Command Code
 * (`…/provider/v1`), Cloudflare's Workers AI (its Clef models, at its own `run` route), a gateway of the owner's own.
 * They differ in where a call goes, how a model is named, and whether their model list says which models decide.
 */

export type JevTarget = schema.StoredJevTarget;
export type JevProvider = JevTarget["provider"];
export const JEV_PROVIDERS: readonly JevProvider[] = [
  "typesafe",
  "openrouter",
  "opencode",
  "opencode-go",
  "commandcode",
  "cloudflare",
  "other",
];

/** How a provider takes the request. */
type Wire = "systemone" | "openrouter" | "cloudflare";

interface Preset {
  wire: Wire;
  /** The API's base. Cloudflare's names the owner's account: `{account}`. */
  baseURL: string | null;
  /** Its model list: absent, `{base}/models`; null, none to read (models are typed or the preset's). */
  listURL?: string | null;
  /** Whether reading the list needs the key. */
  listNeedsKey: boolean;
  /** Models offered when there is no list to read. */
  known?: JevModel[];
}

export interface JevModel {
  id: string;
  label?: string;
  /** It reads images (a screen's checks); `box` is Jev's alone, so only Jev's models are sent one. */
  images?: boolean;
  /** US$ per million input tokens, as the provider lists it. Output is free on every decision API read so far. */
  inputPrice?: number;
}

const OPENROUTER_DECISIONS = "https://openrouter.ai/api/v1/models?output_modalities=decisions";

/** Read 2026-12-04 from each provider's model list and docs (ADR 0073 §11). */
const PRESETS: Record<JevProvider, Preset> = {
  typesafe: { wire: "systemone", baseURL: "https://api.typesafe.ai/v1", listNeedsKey: true },
  openrouter: { wire: "openrouter", baseURL: null, listURL: OPENROUTER_DECISIONS, listNeedsKey: false },
  opencode: {
    wire: "systemone",
    baseURL: "https://opencode.ai/inference/systemone/v1",
    listURL: "https://opencode.ai/zen/v1/models",
    listNeedsKey: false,
  },
  "opencode-go": {
    wire: "systemone",
    baseURL: "https://opencode.ai/inference/go/systemone/v1",
    listURL: "https://opencode.ai/inference/go/v1/models",
    listNeedsKey: false,
  },
  // Its `/v1/models` lists its chat models only: these are the decision models its endpoint takes, as its own
  // refusal names them (`typesafe/jev`, `typesafe/jev-1.14.0`). It bills them to the plan (`cost` 0): no price.
  commandcode: {
    wire: "systemone",
    baseURL: "https://api.commandcode.ai/provider/v1",
    listURL: null,
    listNeedsKey: true,
    known: [
      { id: "typesafe/jev", label: "Jev" },
      { id: "typesafe/jev-1.14.0", label: "Jev 1.14" },
    ],
  },
  // Workers AI has no list of its decision models: these are its Clef models (developers.cloudflare.com/workers-ai).
  cloudflare: {
    wire: "cloudflare",
    baseURL: "https://api.cloudflare.com/client/v4/accounts/{account}/ai",
    listURL: null,
    listNeedsKey: true,
    known: [
      { id: "@cf/cloudflare/clef-flash", label: "Clef Flash", inputPrice: 0.038 },
      { id: "@cf/cloudflare/clef", label: "Clef", inputPrice: 0.24 },
      { id: "@cf/cloudflare/clef-omni", label: "Clef Omni", inputPrice: 0.15 },
    ],
  },
  other: { wire: "systemone", baseURL: null, listNeedsKey: true },
};

const OPENROUTER_URL = "https://openrouter.ai";
/** OpenRouter's attribution: the product, never a self-hosted server's own address (ADR 0087 §5). */
const OPENROUTER_HEADERS = { "HTTP-Referer": "https://agentes.chat", "X-OpenRouter-Title": "agentes.chat" };
/** One id for this process's decisions, for a gateway that asks for a session (OpenCode's). */
const SESSION = crypto.randomUUID();

/** A key saved before §11 says where it goes by its prefix: OpenRouter's `sk-or-`, else TypeSafe's. */
export const legacyJevTarget = (key: string): JevTarget => ({
  provider: key.startsWith("sk-or-") ? "openrouter" : "typesafe",
  baseURL: null,
  model: null,
  visionModel: null,
  inputPrice: null,
});

/**
 * The address a call goes to: the target's own, else its preset's. `override`: TypeSafe's origin this server was
 * built with (tests, evals), without its `/v1`.
 */
export const jevBaseOf = (t: JevTarget, override?: string) =>
  (
    t.baseURL ??
    (t.provider === "typesafe" && override ? `${override.replace(/\/+$/, "")}/v1` : PRESETS[t.provider].baseURL) ??
    ""
  ).replace(/\/+$/, "");

/** Jev's name on OpenRouter for TypeSafe's aliases and releases (§9); any other OpenRouter id as it is. */
export const openRouterJevModel = (model: string) =>
  model.includes("/")
    ? model
    : model === "jev-latest" || model === "jev-preview"
      ? "~typesafe/jev-latest"
      : `typesafe/${model}`;

/** Whether the provider is TypeSafe's Jev itself, whose defaults (`jev-latest`, `jev-preview`) the callers name. */
export const servesJevByDefault = (t: JevTarget) => t.provider === "typesafe" || t.provider === "openrouter";

/**
 * The model a call asks for: the target's own, else, on TypeSafe and OpenRouter, the one the caller named. Null: this
 * provider has no model for it (images where none was chosen), so the next step decides.
 */
export function jevModelFor(t: JevTarget, asked: string, vision: boolean): string | null {
  if (vision) return t.visionModel ?? (servesJevByDefault(t) ? asked : null);
  return t.model ?? (servesJevByDefault(t) ? asked : null);
}

export interface JevRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** The HTTP request for one System One call, as the target's provider takes it. */
export function jevRequest(
  t: JevTarget,
  apiKey: string,
  body: { model: string } & Record<string, unknown>,
  o: { baseURL?: string; headers?: Record<string, string>; version?: string } = {},
): JevRequest {
  const wire = PRESETS[t.provider].wire;
  const auth = { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
  if (wire === "openrouter") {
    return {
      url: `${OPENROUTER_URL}/api/alpha/decisions`,
      headers: { ...auth, ...OPENROUTER_HEADERS },
      body: { ...body, model: openRouterJevModel(body.model) },
    };
  }
  const base = jevBaseOf(t, o.baseURL);
  if (wire === "cloudflare") {
    // Workers AI takes the model in the address and its short name in the body (`clef`), and images as `images`.
    const { assets, ...rest } = body as { assets?: Record<string, unknown> };
    return {
      url: `${base}/run/${body.model}`,
      headers: auth,
      body: { ...rest, model: body.model.replace(/^.*\//, "") },
    };
  }
  // TypeSafe's own image header goes to TypeSafe alone.
  const extra = t.provider === "typesafe" ? o.headers : undefined;
  return {
    url: `${base}/systemone`,
    headers: { ...auth, ...extra, ...endpointHeaders(base, SESSION, o.version) },
    body,
  };
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/**
 * The answer in TypeSafe's shape: Cloudflare wraps it (`{ result, success, errors }`), OpenRouter names the model
 * with its slash id. Usage rows keep the provider's own name for the model that answered.
 */
export function jevAnswerOf(t: JevTarget, body: unknown): unknown {
  const root = obj(body);
  if (!root) return body;
  const inner =
    PRESETS[t.provider].wire === "cloudflare" && obj(root.result) ? (root.result as Record<string, unknown>) : root;
  if (t.provider === "openrouter" && typeof inner.model === "string" && !t.model)
    inner.model = inner.model.replace(/^~?typesafe\//, "");
  return inner;
}

/** An error's words, wherever a provider puts them: TypeSafe's `detail`, OpenRouter's `error`, Cloudflare's `errors`. */
export function jevErrorWords(body: unknown): string {
  const b = obj(body);
  const detail = b?.detail;
  const d = obj(detail);
  const errors = Array.isArray(b?.errors)
    ? b.errors.map((e) => obj(e)?.message).filter((m) => typeof m === "string")
    : [];
  const error = obj(b?.error);
  return [
    typeof detail === "string" ? detail : `${d?.error_type ?? ""} ${d?.message ?? ""}`,
    typeof error?.message === "string" ? error.message : "",
    ...errors,
  ].join(" ");
}

/**
 * Whether an answer holds one for every question asked. Another provider's answer is checked before it is read: a
 * missing answer read as a probability of 0 would be a confident "no" (nobody answers, nothing is remembered).
 */
export function answersEvery(body: unknown, questions: unknown): boolean {
  const answers = obj(obj(body)?.answers);
  const asked = obj(questions);
  if (!answers || !asked) return false;
  return Object.keys(asked).every((id) => obj(answers[id]) !== null);
}

/** Who a provider's errors are named after, in the server's own messages. */
export const jevProviderName = (p: JevProvider) =>
  ({
    typesafe: "TypeSafe",
    openrouter: "OpenRouter",
    opencode: "OpenCode",
    "opencode-go": "OpenCode Go",
    commandcode: "Command Code",
    cloudflare: "Cloudflare",
    other: "The provider",
  })[p];

const MODEL_ID = /^[\w.:/@~+-]{1,200}$/;
const ACCOUNT_ID = /^[0-9a-f]{32}$/i;

export interface JevNet {
  /** Addresses on this server's network and http allowed (`MODEL_ENDPOINTS_PRIVATE`, ADR 0146 §6). */
  allowPrivate: boolean;
  resolveHost?: ResolveHost;
}

/**
 * The target an owner chose, checked. A typed address (`other`) is the API's base as its model list prints it
 * (`…/v1`), a pasted `/systemone` left out; without `allowPrivate`, https only and every address it resolves to public.
 * Cloudflare takes the account's id in place of an address.
 */
export async function jevTargetOf(
  input: {
    provider: JevProvider;
    baseURL?: string | null;
    accountId?: string | null;
    model?: string | null;
    visionModel?: string | null;
    inputPrice?: number | null;
  },
  net: JevNet,
  /** For reading a model list: no model needed yet. */
  o: { listing?: boolean } = {},
): Promise<JevTarget> {
  const { provider } = input;
  if (!JEV_PROVIDERS.includes(provider)) throw new ValidationError("Pick who serves Jev", "jev_provider_invalid");
  let baseURL: string | null = null;
  if (provider === "other") {
    const raw = (input.baseURL ?? "").trim();
    let url: URL;
    if (net.allowPrivate) {
      try {
        url = new URL(raw);
      } catch {
        throw new ValidationError("That address isn't a URL.", "jev_endpoint_invalid");
      }
      if (url.protocol !== "https:" && url.protocol !== "http:")
        throw new ValidationError("Use an https:// or http:// address.", "jev_endpoint_invalid");
    } else {
      url = await assertPublicHttpsUrl(raw, net.resolveHost).catch(() => {
        throw new ValidationError("Use a public https:// address.", "jev_endpoint_invalid");
      });
    }
    if (url.username || url.password || url.search || url.hash)
      throw new ValidationError("The address can't have a user, a password or a query.", "jev_endpoint_invalid");
    baseURL = `${url.origin}${url.pathname.replace(/\/+$/, "").replace(/\/systemone$/, "")}`;
  } else if (provider === "cloudflare") {
    const account = (input.accountId ?? "").trim();
    if (!ACCOUNT_ID.test(account))
      throw new ValidationError("A Cloudflare account id is 32 letters and digits.", "jev_endpoint_invalid");
    baseURL = (PRESETS.cloudflare.baseURL as string).replace("{account}", account.toLowerCase());
  }
  const modelOf = (v: string | null | undefined) => {
    const m = v?.trim();
    if (!m) return null;
    if (!MODEL_ID.test(m)) throw new ValidationError("That model id doesn't look like one.", "jev_model_invalid");
    return m;
  };
  const model = modelOf(input.model);
  // Every provider but TypeSafe's Jev needs its model named.
  if (!model && !o.listing && provider !== "typesafe" && provider !== "openrouter")
    throw new ValidationError("Pick the decision model.", "jev_model_invalid");
  const price = input.inputPrice;
  if (price !== undefined && price !== null && !(Number.isFinite(price) && price >= 0 && price <= 1000))
    throw new ValidationError("A price is US$ per million input tokens, 0 to 1000.", "jev_price_invalid");
  return { provider, baseURL, model, visionModel: modelOf(input.visionModel), inputPrice: price ?? null };
}

/** The Cloudflare account a target names, for the screen (it isn't secret). */
export const cloudflareAccountOf = (t: JevTarget) =>
  t.provider === "cloudflare" ? (t.baseURL?.match(/\/accounts\/([0-9a-f]{32})\//i)?.[1] ?? null) : null;

const LIST_TIMEOUT_MS = 10_000;
const LIST_MAX_BYTES = 4_000_000;
const MAX_LISTED = 300;

const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
};
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * The decision models in a model list: OpenCode marks them `type: "decision"`, OpenRouter by their output
 * (`architecture.output_modalities` holds `decisions`). A list that marks nothing (TypeSafe's, a gateway's) is all
 * decision models. Each with what it reads and its input price where the list says.
 */
export function parseJevModels(body: unknown): JevModel[] {
  const root = obj(body);
  const rows = (Array.isArray(root?.data) ? root.data : Array.isArray(root?.models) ? root.models : [])
    .map(obj)
    .filter((r): r is Record<string, unknown> => r !== null);
  const marked = rows.some((r) => r.type !== undefined || obj(r.architecture) !== null);
  const out: JevModel[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const arch = obj(r.architecture);
    const decides =
      r.type === "decision" ||
      strings(arch?.output_modalities).includes("decisions") ||
      (typeof arch?.modality === "string" && arch.modality.endsWith("->decisions"));
    if (marked && !decides) continue;
    const id = [r.id, r.model].find((v): v is string => typeof v === "string");
    if (!id || !MODEL_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    const inputs = [...strings(obj(r.modalities)?.input), ...strings(arch?.input_modalities)];
    // OpenCode lists US$ per million (`cost.text.input.price`), OpenRouter US$ per token (`pricing.prompt`).
    const perMillion = num(obj(obj(obj(r.cost)?.text)?.input)?.price);
    const perToken = num(obj(r.pricing)?.prompt);
    const price = perMillion ?? (perToken !== undefined ? Math.round(perToken * 1e6 * 1e6) / 1e6 : undefined);
    const name = typeof r.name === "string" && r.name.trim() && r.name.length <= 120 ? r.name.trim() : undefined;
    out.push({
      id,
      ...(name && name !== id ? { label: name } : {}),
      ...(inputs.some((m) => m.startsWith("image")) ? { images: true } : {}),
      ...(price !== undefined ? { inputPrice: price } : {}),
    });
    if (out.length >= MAX_LISTED) break;
  }
  return out;
}

export type JevModelList = { models: JevModel[]; listed: boolean; status?: number };

/**
 * The decision models a provider offers: read from its list (with the key where the list needs one, ten seconds, 4 MB),
 * else the preset's known models, else none (`listed: false`: the owner types the id). Never throws for a list that
 * can't be read: the screen then asks for an id.
 */
export async function listJevModels(
  t: JevTarget,
  apiKey: string | null,
  http: typeof fetch = fetch,
): Promise<JevModelList> {
  const preset = PRESETS[t.provider];
  if (preset.known) return { models: preset.known, listed: true };
  const base = jevBaseOf(t);
  const url = preset.listURL === null ? null : (preset.listURL ?? (base ? `${base}/models` : null));
  if (!url || (preset.listNeedsKey && !apiKey)) return { models: [], listed: false };
  let res: Response;
  try {
    res = await http(url, {
      headers: {
        accept: "application/json",
        ...(apiKey && preset.listNeedsKey ? { authorization: `Bearer ${apiKey}` } : {}),
        ...endpointHeaders(url, SESSION),
      },
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });
  } catch {
    return { models: [], listed: false };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { models: [], listed: false, status: res.status };
  }
  const length = Number(res.headers.get("content-length"));
  if (length > LIST_MAX_BYTES) {
    await res.body?.cancel().catch(() => {});
    return { models: [], listed: false };
  }
  const text = await res.text().catch(() => "");
  if (text.length > LIST_MAX_BYTES) return { models: [], listed: false };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { models: [], listed: false };
  }
  const models = parseJevModels(body);
  return { models, listed: models.length > 0 };
}

/** Whether the target's provider has a model that reads images (a screen's checks go to it). Null target: no key. */
export const jevSeesImages = (t: JevTarget | null) => t !== null && jevModelFor(t, "jev-preview", true) !== null;
