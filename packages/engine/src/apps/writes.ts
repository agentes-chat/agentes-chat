import { and, eq, gte, inArray, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import { getAgent, listAgents } from "../agents";
import { recordAudit } from "../audit";
import { TooManyError, ValidationError } from "../errors";
import { notifyAppCreated } from "../notification-producers";
import type { AppPrincipal } from "./grants";
import type { AppsToolDeps } from "./tools";

const { auditLog } = schema;

/** Writes per person and workspace that manage the workspace, across their apps. */
const MANAGE_LIMITS = [
  { limit: 30, windowMs: 60_000 },
  { limit: 300, windowMs: 86_400_000 },
];
/** How long an idempotency key keeps answering with what it made. */
const KEY_MS = 7 * 86_400_000;

/*
 * Fields checked as strictly as zod's own limits, by refinements `tools/list` doesn't print: every bound and uuid
 * pattern would cost characters of its size budget (60,000 for every tool, mcp.test.ts).
 */
/** Text of `min` to `max` characters. */
export const text = (max: number, min = 0) =>
  z.string().refine((v) => v.length >= min && v.length <= max, `Between ${min} and ${max} characters`);
/** A name: trimmed, 1 to `max` characters. */
export const named = (max: number) =>
  z
    .string()
    .trim()
    .refine((v) => v.length >= 1 && v.length <= max, `Between 1 and ${max} characters`);
/** A whole number from `min` to `max`. */
export const int = (min: number, max: number) =>
  z.number().refine((v) => Number.isInteger(v) && v >= min && v <= max, `A whole number from ${min} to ${max}`);
/** A number from `min` to `max`. */
export const num = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  z.number().refine((v) => v >= min && v <= max, `From ${min} to ${max}`);
/** At most `max` items. */
export const list = <T extends z.ZodType>(item: T, max: number) =>
  z.array(item).refine((v) => v.length <= max, `At most ${max} items`);
export const ID = z.string().refine((v) => z.uuid().safeParse(v).success, "Not an id");
export const IDS = list(ID, 200);
export const KEY = text(64, 1).optional();
export const AGENT_REF = text(64, 1);

export type MadeKind = "agent" | "skill" | "routine" | "memory" | "channel";

/**
 * What every app write shares (ADR 0119 addendum of 2026-12-08): the person's rate limit, the audit row with the app's
 * name, and idempotency keys that answer a retry with what the first call did. Audit details and repeat summaries
 * never carry a secret.
 */
export function appWrites(deps: AppsToolDeps, p: AppPrincipal) {
  const allow = async () => {
    for (const [i, rule] of MANAGE_LIMITS.entries()) {
      const r = await deps.rateLimiter.consume(`mcp:manage:${i}:${p.userId}:${p.orgId}`, rule);
      if (!r.allowed) throw new TooManyError("Too many items created from apps.");
    }
  };

  /** The audit row this connection wrote with `key` for `kind`, within the key's 7 days. */
  // ponytail: two calls with one key at the same moment can both run; a unique (grant, key) row if that shows up.
  const keyed = async (key: string, kind: string, actions: string[]) => {
    const [row] = await deps.db
      .select({ id: auditLog.targetId, details: auditLog.details })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.orgId, p.orgId),
          inArray(auditLog.action, actions),
          eq(auditLog.targetType, kind),
          gte(auditLog.createdAt, new Date(Date.now() - KEY_MS)),
          sql`${auditLog.details}->>'grantId' = ${p.grantId}`,
          sql`${auditLog.details}->>'key' = ${key}`,
        ),
      )
      .limit(1);
    return row ?? null;
  };

  /** What this connection already made with `key`: its id. */
  const madeWith = async (key: string | undefined, kind: MadeKind) =>
    key ? ((await keyed(key, kind, ["apps.created"]))?.id ?? null) : null;

  /** Audited as the person through the app, and told to them in their inbox (never undoes the creation). */
  const made = async (kind: MadeKind, id: string, name: string, key: string | undefined) => {
    await recordAudit(deps.db, {
      orgId: p.orgId,
      actor: { type: "person", id: p.userId },
      action: "apps.created",
      target: { type: kind, id },
      details: { grantId: p.grantId, client: p.app.name, name, ...(key ? { key } : {}) },
    });
    await notifyAppCreated(
      { db: deps.db, pubsub: deps.pubsub },
      { orgId: p.orgId, userId: p.userId, grantId: p.grantId, app: p.app.name, kind, id },
    ).catch((error) => deps.report?.(error, { tool: "notify", orgId: p.orgId }));
  };

  /**
   * Runs one change once per key: rate-limited, then audited (`apps.changed`) with the app, the action and a summary
   * of ids and outcomes (`summarize`). The same key again answers with that summary and `repeated: true`, running
   * nothing. A result that shows a secret once passes `summary` with the secret taken out.
   */
  const once = async (
    kind: string,
    action: string,
    key: string | undefined,
    run: () => Promise<{ id?: string | null; out: Record<string, unknown>; summary?: Record<string, unknown> }>,
  ): Promise<Record<string, unknown>> => {
    if (key) {
      const row = await keyed(key, kind, ["apps.changed"]);
      if (row && (row.details as { action?: unknown }).action === action)
        return { ...((row.details as { result?: Record<string, unknown> }).result ?? {}), repeated: true };
    }
    await allow();
    const { id, out, summary } = await run();
    await recordAudit(deps.db, {
      orgId: p.orgId,
      actor: { type: "person", id: p.userId },
      action: "apps.changed",
      target: { type: kind, id: id ?? null },
      details: {
        grantId: p.grantId,
        client: p.app.name,
        action,
        result: { ...(id ? { id } : {}), ...summarize(summary ?? out) },
        ...(key ? { key } : {}),
      },
    });
    return out;
  };

  /** An agent of the workspace by id or handle; an archived one by its id only (it has no handle in use). */
  const agentByRef = async (ref: string) => {
    const handle = ref.replace(/^@/, "").toLowerCase();
    const agent =
      (await listAgents(deps.db, p.userId, p.orgId)).find((a) => a.id === ref || a.handle.toLowerCase() === handle) ??
      (z.uuid().safeParse(ref).success ? await getAgent(deps.db, p.orgId, ref) : null);
    if (!agent) throw new ValidationError(`No agent "${ref}" in this workspace. list_agents lists the agents.`);
    return agent;
  };

  return { allow, madeWith, made, once, agentByRef };
}

/**
 * What a write's audit row keeps, which people with `view_audit` read: ids and outcomes only (numbers, booleans and
 * ids), never text. A name, a body, a mailbox's address, an approval's words or a location belong to whoever may read
 * the thing itself. `regenerate` names the action that makes a new secret.
 */
export const summarize = (out: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(out).filter(
      ([k, v]) =>
        v === null ||
        typeof v === "number" ||
        typeof v === "boolean" ||
        (typeof v === "string" && (/^id$|_id$|[a-z]Id$/.test(k) || k === "regenerate") && v.length <= 64),
    ),
  );

/** The fields an action needs that the call left out, as one refusal naming them. */
export function needs(action: string, args: Record<string, unknown>, fields: string[]) {
  const missing = fields.filter((f) => args[f] === undefined || args[f] === null);
  if (missing.length > 0) throw new ValidationError(`${action} needs ${missing.join(", ")}.`);
}

/** A value an action needs: the field itself, or a refusal naming it. */
export function need<T>(action: string, name: string, value: T | undefined | null): T {
  if (value === undefined || value === null) throw new ValidationError(`${action} needs ${name}.`);
  return value;
}
