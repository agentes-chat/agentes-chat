import type { KeyWrapper } from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import { type AuditEntry, auditEveryOrg } from "./audit";
import { openSecret, sealSecret } from "./crypto";
import { ConflictError, ValidationError } from "./errors";
import { type JevState, jevStateOf } from "./jev-key";

const { jevProviders } = schema;

/**
 * A third-party provider that speaks TypeSafe's `/v1/systemone` protocol (ADR 0295): Laya's own `laya-serve`,
 * LiteLLM's `/v1/systemone` route, or anything else that answers the same shapes. The installation's owner adds
 * one in Settings; every workspace on the server is then decided by it.
 *
 * Its address is the operator's own, not a person's typing, so it is not checked by the outbound guard
 * (`net-guard.ts`): the guard is for addresses a workspace names.
 */

/** What a provider looks like in Settings: its name, address, model and whether it has a key. */
export interface JevProviderView {
  name: string;
  baseUrl: string;
  model: string;
  /** Whether it wants a key. */
  hasKey: boolean;
  /** Its key's last 4 characters. The key itself never leaves the server. */
  keyHint: string | null;
  /** Whether Jev is called on this one. */
  active: boolean;
}

/** A provider as the server holds it: the view plus the key it opens with (null: it wants none). */
export interface JevProvider extends JevProviderView {
  /** Its key, opened with the installation's secret. Null: it wants none, or the row can't be opened. */
  key: string | null;
}

/** How a provider's calls went: the same reading as any Jev key's (`jev-key.ts`). */
export type JevProviderState = Exclude<JevState, "off">;

/** The address as it is written: no trailing slash, so the protocol's path is appended to it. */
export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/**
 * An address this server may call: an http or https URL with a host. A name without a scheme is refused, so the
 * request's path is never guessed.
 */
export function validateBaseUrl(url: string): string {
  const base = normalizeBaseUrl(url);
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    throw new ValidationError("The address isn't a URL (it needs http:// or https://).", "jev_provider_invalid");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError("The address must be http:// or https://.", "jev_provider_invalid");
  }
  if (!parsed.hostname) throw new ValidationError("The address has no host.", "jev_provider_invalid");
  return base;
}

/** A model's name on the provider: printable, no spaces (it goes in the request body as it is). */
export function validateModel(model: string): string {
  const name = model.trim();
  if (!name || name.length > 200 || !/^[\w.:@/-]+$/.test(name)) {
    throw new ValidationError(
      "The model's name isn't right (letters, digits, `.`, `-`, `_`, `/` or `:`).",
      "jev_provider_invalid",
    );
  }
  return name;
}

/** A provider's name in Settings: what its owner calls it. */
export function validateProviderName(name: string): string {
  const clean = name.trim();
  if (!clean || clean.length > 60) {
    throw new ValidationError("The name is empty or too long.", "jev_provider_invalid");
  }
  return clean;
}

/**
 * A key for the provider, or none: some servers (Laya's, for one) want no key at all. A key is printable ASCII
 * with no spaces, like every other key here (ADR 0073): a pasted curly quote would fail in fetch and read as an
 * outage the provider never had.
 */
export function validateProviderKey(apiKey: string | null | undefined): string | null {
  if (apiKey === null || apiKey === undefined || apiKey.trim() === "") return null;
  const key = apiKey.trim();
  if (!/^[\x21-\x7E]+$/.test(key)) {
    throw new ValidationError(
      "The key can't be sent as it is (no spaces, no unusual characters).",
      "jev_provider_invalid",
    );
  }
  return key;
}

/** The row as the server holds it, with its key opened. */
async function providerOf(row: typeof jevProviders.$inferSelect, keyWrappers: KeyWrapper[]): Promise<JevProvider> {
  let key: string | null = null;
  if (row.ciphertext && row.wrappedDataKey && row.kekId) {
    key = await openSecret(
      keyWrappers,
      {
        ciphertext: row.ciphertext,
        wrappedDataKey: row.wrappedDataKey,
        kekId: row.kekId,
      },
      `jev-provider|${row.name}`,
    ).catch(() => null);
  }
  return {
    name: row.name,
    baseUrl: row.baseUrl,
    model: row.model,
    hasKey: Boolean(row.keyHint),
    keyHint: row.keyHint,
    active: row.active,
    key,
  };
}

/** Every provider this installation has, the active one first. */
export async function listJevProviders(db: Database, keyWrappers: KeyWrapper[]): Promise<JevProvider[]> {
  const rows = await db.select().from(jevProviders);
  const providers = await Promise.all(rows.map((row) => providerOf(row, keyWrappers)));
  return providers.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
}

/** The provider Jev is called on, or null: none is set, or the one that is can't be opened. */
export async function activeJevProvider(db: Database, keyWrappers: KeyWrapper[]): Promise<JevProvider | null> {
  const [row] = await db.select().from(jevProviders).where(eq(jevProviders.active, true)).limit(1);
  if (!row) return null;
  const provider = await providerOf(row, keyWrappers);
  return provider.key === null && provider.hasKey ? null : provider;
}

/**
 * Adds or replaces a provider, and makes it the active one. Its key is sealed like every other secret (ADR 0007)
 * and never returned; a provider that wants no key stores none, and a save that leaves the key out keeps the one
 * already sealed (the owner edits the model without pasting the key again).
 *
 * Every workspace on the server is decided by it, so each one's audit log says who changed it.
 */
export async function saveJevProvider(deps: {
  db: Database;
  keyWrapper: KeyWrapper;
  keyWrappers: KeyWrapper[];
  name: string;
  baseUrl: string;
  model: string;
  apiKey?: string | null;
  actor: AuditEntry["actor"];
  fetch?: typeof fetch;
}): Promise<JevProvider> {
  const name = validateProviderName(deps.name);
  const baseUrl = validateBaseUrl(deps.baseUrl);
  const model = validateModel(deps.model);
  // The key as it comes: absent keeps the one already sealed (the owner edits the model without pasting the key
  // again), an empty one means the provider wants none, a written one replaces it.
  const wanted = deps.apiKey === undefined ? undefined : validateProviderKey(deps.apiKey);
  const existing = await rowOf(deps.db, name);
  const key = await keyValues(deps, name, wanted, existing);
  const values = {
    baseUrl,
    model,
    ...key,
    active: true,
    updatedBy: deps.actor.id,
    updatedAt: new Date(),
  };
  await deps.db.transaction(async (tx) => {
    // One at a time: the one that was active stops being it.
    await tx.update(jevProviders).set({ active: false, updatedAt: new Date() });
    await tx
      .insert(jevProviders)
      .values({ name, ...values })
      .onConflictDoUpdate({ target: jevProviders.name, set: values });
    await auditEveryOrg(tx, name, deps.actor, "jev.provider_saved", {
      baseUrl,
      model,
      hasKey: Boolean(key.keyHint),
    });
  });
  return providerOf({ name, ...values }, deps.keyWrappers);
}

/** The row as it is stored, for the key's own sake (a save that keeps the key already sealed). */
async function rowOf(db: Database, name: string): Promise<typeof jevProviders.$inferSelect | null> {
  const [row] = await db.select().from(jevProviders).where(eq(jevProviders.name, name)).limit(1);
  return row ?? null;
}

/**
 * The four parts of a sealed key, as they are stored. A key that is written is sealed afresh (ADR 0007); a key that
 * isn't being changed keeps the parts already there; a provider that wants none stores none.
 */
async function keyValues(
  deps: { keyWrapper: KeyWrapper },
  name: string,
  wanted: string | null | undefined,
  existing: typeof jevProviders.$inferSelect | null,
): Promise<{ ciphertext: string | null; wrappedDataKey: string | null; kekId: string | null; keyHint: string | null }> {
  if (wanted) {
    const sealed = await sealSecret(deps.keyWrapper, wanted, `jev-provider|${name}`);
    return {
      ciphertext: sealed.ciphertext,
      wrappedDataKey: sealed.wrappedDataKey,
      kekId: sealed.kekId,
      keyHint: wanted.slice(-4),
    };
  }
  if (wanted === undefined && existing) {
    return {
      ciphertext: existing.ciphertext,
      wrappedDataKey: existing.wrappedDataKey,
      kekId: existing.kekId,
      keyHint: existing.keyHint,
    };
  }
  return { ciphertext: null, wrappedDataKey: null, kekId: null, keyHint: null };
}

/** The provider with that name, or null. */
export async function findProvider(db: Database, name: string): Promise<JevProvider | null> {
  const [row] = await db.select().from(jevProviders).where(eq(jevProviders.name, name)).limit(1);
  return row
    ? {
        name: row.name,
        baseUrl: row.baseUrl,
        model: row.model,
        hasKey: Boolean(row.keyHint),
        keyHint: row.keyHint,
        active: row.active,
        key: null,
      }
    : null;
}

/** Makes a provider the active one. */
export async function activateJevProvider(deps: {
  db: Database;
  name: string;
  actor: AuditEntry["actor"];
}): Promise<JevProviderView> {
  const row = await findProvider(deps.db, deps.name);
  if (!row) throw new ConflictError("There's no provider with that name.", "jev_provider_missing");
  await deps.db.transaction(async (tx) => {
    await tx.update(jevProviders).set({ active: false, updatedAt: new Date() });
    await tx
      .update(jevProviders)
      .set({ active: true, updatedAt: new Date(), updatedBy: deps.actor.id })
      .where(eq(jevProviders.name, deps.name));
    await auditEveryOrg(tx, deps.name, deps.actor, "jev.provider_activated", { name: deps.name });
  });
  return { ...row, active: true };
}

/** Removes a provider. The active one goes too: the server falls back to TypeSafe. */
export async function removeJevProvider(deps: {
  db: Database;
  name: string;
  actor: AuditEntry["actor"];
}): Promise<void> {
  const row = await findProvider(deps.db, deps.name);
  if (!row) return;
  await deps.db.transaction(async (tx) => {
    await tx.delete(jevProviders).where(eq(jevProviders.name, deps.name));
    await auditEveryOrg(tx, deps.name, deps.actor, "jev.provider_removed", { name: deps.name });
  });
}

/**
 * A tiny real call to the provider: it is the only way to say that its address answers and that its key is
 * accepted. The question is the same one the key check asks TypeSafe (about 50 tokens), so a provider that wants
 * no key is asked the same way.
 */
export async function checkJevProvider(
  provider: JevProvider,
  o: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<JevProviderState> {
  const question = {
    type: "noul",
    instructions: "Is the state the word ok?",
    criteria: { true: "The state is the word ok.", false: "The state is something else." },
  };
  const url = `${normalizeBaseUrl(provider.baseUrl)}/v1/systemone`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (provider.key) headers.authorization = `Bearer ${provider.key}`;
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: provider.model, state: "ok", questions: { ok: question } }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
    });
  } catch (error) {
    const late = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return late ? "down" : "down";
  }
  const body: unknown = await res.json().catch(() => null);
  // The same reading as TypeSafe's own key: a refusal is the key's fault, a limit or an outage is not.
  const state = jevStateOf(res.status, body, "typesafe");
  if (!state || state === "off") return "unchecked";
  return state;
}
