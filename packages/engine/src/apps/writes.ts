import type { BlobStore, KeyWrapper } from "@agenteschat/adapters";
import { and, eq, gte, inArray, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import type { AgentDeletionDeps } from "../agent-deletion";
import type { AgentProxyDeps } from "../agent-proxies";
import type { ArtifactDeps } from "../artifacts";
import { recordAudit } from "../audit";
import type { KeyVerifier } from "../credentials";
import type { DatabaseDeps } from "../databases/connections";
import type { EndpointNet } from "../endpoints";
import { TooManyError, ValidationError } from "../errors";
import type { ModelGateway } from "../gateway";
import type { LiveDeps, LiveDocs } from "../live/docs";
import type { MachineCaller } from "../machine-hub";
import type { RoutineDeps } from "../routines";
import type { SearchDeps } from "../search";
import type { SkillDeps } from "../skills";
import type { StorageDeps } from "../storage";
import type { VaultDeps } from "../vault/service";
import type { WikiDeps } from "../wiki";
import type { AppPrincipal } from "./grants";
import { type AppsToolDeps, AppToolError, cleanUntrusted } from "./tools";

const { auditLog } = schema;

/**
 * What every write through `/mcp` shares (ADR 0119 addendum on parity): a rate limit per person and workspace, an
 * audit row with the app's name, and an idempotency key that answers a retry with what the first call did.
 */

/** Manage writes per person and workspace, across their apps (the import tools' own limit). */
const MANAGE_LIMITS = [
  { limit: 30, windowMs: 60_000 },
  { limit: 300, windowMs: 86_400_000 },
];
/** Conversation acts per person and workspace: `send_to_agent`'s own limit, shared with it. */
const SEND_LIMITS = [
  { limit: 20, windowMs: 60_000 },
  { limit: 500, windowMs: 86_400_000 },
];
/** How long an idempotency key keeps answering with what it did. */
const KEY_MS = 7 * 86_400_000;
/** The summary kept with a key: what a retry answers with. Past this size, only its id. */
const SUMMARY_CHARS = 2_000;

/** Fields that never leave as text read from a result: what grants access. */
const SECRET_KEY = /secret|password|passphrase|token|apikey|api_key|privatekey|connectionstring|cookie|^key$/i;
/** Free text others wrote: fenced by `toolResult` as content, never instructions. */
const FREE_TEXT = new Set([
  "body",
  "comment",
  "content",
  "context",
  "description",
  "instructions",
  "markdown",
  "message",
  "note",
  "preview",
  "prompt",
  "reason",
  "snippet",
  "summary",
  "text",
  "topic",
]);
const TEXT_CHARS = 8_000;
const STRING_CHARS = 500;

/**
 * An engine view as tool data: secrets out, free text fenced as `untrusted_text`, other strings cleaned of hidden
 * characters and cut, dates as ISO text. What the app routes answer, read by the app's model instead of a person.
 */
export function asData(value: unknown, depth = 0): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return cleanUntrusted(value, STRING_CHARS).text;
  if (value === null || typeof value !== "object") return value;
  if (depth > 8) return null;
  if (value instanceof Uint8Array) return null;
  if (Array.isArray(value)) return value.map((v) => asData(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value).flatMap(([k, v]) => {
      if (SECRET_KEY.test(k) && (typeof v === "string" || (v !== null && typeof v === "object"))) return [];
      if (FREE_TEXT.has(k) && typeof v === "string")
        return [[k, v ? { untrusted_text: cleanUntrusted(v, TEXT_CHARS).text } : v]];
      return [[k, asData(v, depth + 1)]];
    }),
  );
}

/**
 * What the area tools reach beyond the database, built by the server from the same deps its app routes use: each
 * tool calls an engine function with what its route passes it. A service a server doesn't run throws as its route
 * does.
 */
export interface AppsServices {
  /** `AGENTES_SECRET`: invitation and invite-link tokens. */
  secret: string;
  /** The server sends email (an invitation's link is mailed, not handed back). */
  emailDelivers: boolean;
  /** The server runs its own computer for each workspace (`HOST_COMPUTER_TOKEN`). */
  hostComputer: boolean;
  routines: RoutineDeps;
  issueDeletion: AgentDeletionDeps;
  search: SearchDeps;
  wiki: WikiDeps;
  skills: () => SkillDeps;
  artifacts: () => ArtifactDeps;
  liveDeps: () => LiveDeps;
  live: () => LiveDocs;
  storage: () => StorageDeps;
  hub: MachineCaller | null;
  vault: VaultDeps;
  databases: DatabaseDeps;
  proxies: AgentProxyDeps;
  platformBlobs: BlobStore;
  keyWrapper: KeyWrapper;
  keyWrappers: KeyWrapper[];
  /** A provider key's checks for this person now (`keyTester`): none past its limit, and the key saves unchecked. */
  keyCheck: (userId: string) => Promise<{
    fetch?: typeof fetch;
    net?: EndpointNet;
    verify?: KeyVerifier;
    gateway?: Pick<ModelGateway, "verifyStoredKey">;
  }>;
  billing: { secret: string; baseUrl: string } | null;
  referrals: { secret: string; baseUrl: string } | null;
}

/** The server's services, or the words of a server that has none for apps. */
export function services(deps: AppsToolDeps): AppsServices {
  if (!deps.services) throw new AppToolError("This server doesn't offer this through apps.");
  return deps.services;
}

export type WriteScope = "write" | "manage";

/** A result that carries a secret shown once: its `secret` and `url` fields are dropped from what a retry answers. */
const ONCE_FIELDS = new Set(["secret", "url"]);
const withoutOnce = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(withoutOnce)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([k]) => !ONCE_FIELDS.has(k))
            .map(([k, v]) => [k, withoutOnce(v)]),
        )
      : value;

export function appWrites(deps: AppsToolDeps, p: AppPrincipal) {
  const allow = async (scope: WriteScope) => {
    const rules = scope === "manage" ? MANAGE_LIMITS : SEND_LIMITS;
    for (const [i, rule] of rules.entries()) {
      const r = await deps.rateLimiter.consume(
        `mcp:${scope === "manage" ? "manage" : "send"}:${i}:${p.userId}:${p.orgId}`,
        rule,
      );
      if (!r.allowed) throw new TooManyError("Too many changes from apps.");
    }
  };

  /** The summary a key keeps: no secret shown once (at any depth), nothing past its size. */
  const summarize = (out: Record<string, unknown>) => {
    const kept = out.shown_once ? withoutOnce(out) : out;
    const text = JSON.stringify(kept);
    return text.length <= SUMMARY_CHARS ? (kept as Record<string, unknown>) : { id: out.id ?? null };
  };

  /**
   * Runs a write once per `key` for this connection: audited as the person through the app (`apps.created` for a
   * creation, else `apps.changed`), with the action, the fields it was given and what it answered. The same key
   * within 7 days answers that summary with `repeated: true` and runs nothing; a secret it showed stays unshown.
   */
  const once = async (
    w: { scope: WriteScope; kind: string; action: string; creates: boolean; fields: string[]; key?: string },
    run: () => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> => {
    if (w.key) {
      // ponytail: two calls with one key at the same moment can both run; a unique row per key if that shows up.
      const [row] = await deps.db
        .select({ details: auditLog.details })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.orgId, p.orgId),
            inArray(auditLog.action, ["apps.created", "apps.changed"]),
            gte(auditLog.createdAt, new Date(Date.now() - KEY_MS)),
            sql`${auditLog.details}->>'grantId' = ${p.grantId}`,
            sql`${auditLog.details}->>'key' = ${w.key}`,
          ),
        )
        .limit(1);
      const details = row?.details as { action?: string; result?: Record<string, unknown> } | undefined;
      if (details) {
        if (details.action !== `${w.kind}.${w.action}`)
          throw new AppToolError("This idempotency_key was used for another action. Send a new one.");
        const result = details.result ?? {};
        if (!result.shown_once) return { ...result, repeated: true };
        return {
          ...result,
          secret: null,
          shown_once: false,
          repeated: true,
          note: "What the first call showed once isn't shown again. Make a new one to get another.",
        };
      }
    }
    await allow(w.scope);
    const out = await run();
    const summary = summarize(out);
    await recordAudit(deps.db, {
      orgId: p.orgId,
      actor: { type: "person", id: p.userId },
      action: w.creates ? "apps.created" : "apps.changed",
      target: { type: w.kind, id: typeof out.id === "string" ? out.id : "" },
      details: {
        grantId: p.grantId,
        client: p.app.name,
        action: `${w.kind}.${w.action}`,
        changed: w.fields,
        ...(w.key ? { key: w.key } : {}),
        result: summary,
      },
    });
    return out;
  };

  return { allow, once };
}

/**
 * An area tool's input as `tools/list` shows it: the action, its fields as one object (checked by `fieldsOf` when the
 * call runs, listed by `describe_actions`), the confirmation and the idempotency key. Every field of every action in
 * the list would pass the clients' size budget.
 */
export const areaInput = <A extends readonly [string, ...string[]]>(actions: A) =>
  z
    .object({
      action: z.enum(actions),
      fields: z.record(z.string(), z.unknown()).optional(),
      confirm: z.boolean().optional(),
      idempotency_key: z.string().min(1).max(64).optional(),
    })
    .strict();

/** An action's fields, checked against its area's shape: what's wrong is named, never echoed. */
export function fieldsOf<S extends z.ZodObject>(shape: S, given: Record<string, unknown> | undefined): z.output<S> {
  const parsed = shape.safeParse(given ?? {});
  if (!parsed.success)
    throw new ValidationError(
      `Fields not accepted: ${parsed.error.issues.map((i) => `${i.path.join(".") || "fields"}: ${i.message}`).join("; ")}. describe_actions lists each action's fields.`,
    );
  return parsed.data;
}

/** The fields a call was given, by name: what an audit row lists as changed (never their values). */
export const givenFields = (args: Record<string, unknown>) =>
  Object.entries(args)
    .filter(([k, v]) => v !== undefined && k !== "action" && k !== "idempotency_key" && k !== "confirm")
    .map(([k]) => k);

/** The fields an action needs, named when one is missing. */
export function need<T extends Record<string, unknown>, K extends keyof T & string>(
  args: T,
  action: string,
  ...keys: K[]
): T & { [P in K]-?: NonNullable<T[P]> } {
  const missing = keys.filter((k) => args[k] === undefined || args[k] === null);
  if (missing.length > 0) throw new ValidationError(`${action} needs ${missing.join(", ")}.`);
  return args as T & { [P in K]-?: NonNullable<T[P]> };
}

/** An action the app confirms with a dialog: refused without `confirm: true`, with what it does. */
export function confirmed(args: { confirm?: boolean }, what: string) {
  if (args.confirm !== true)
    throw new AppToolError(`Nothing was done. ${what} Send the same call with confirm: true to go ahead.`, {
      code: "confirm_needed",
    });
}

/** An action that isn't idempotent refuses to run without a key: a retry would do it twice. */
export function keyed(args: { idempotency_key?: string }, action: string) {
  if (!args.idempotency_key) throw new ValidationError(`${action} needs idempotency_key: a retry would do it twice.`);
}
