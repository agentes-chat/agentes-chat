import { type KeyWrapper, OutboundAddressError } from "@agenteschat/adapters";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { appsUrls } from "../apps/urls";
import { signWebhook } from "../integrations/webhook";
import { PermanentJobError } from "../outbox";
import { standingRefusal } from "../standing";
import { webhookKeyOf, webhookSecretsOf } from "./manage";
import { renderWakeBody, WAKE_INSTRUCTIONS, WakeBodyError } from "./templates";
import { AGENT_WAKE_EVENT, type WakeView, wakeById } from "./wakes";

const { agents, externalAgents } = schema;

export interface ExternalWebhookDeps {
  db: Database;
  keyWrappers: KeyWrapper[];
  /** `outboundFetch()` in the server: the address checked and pinned at every request, no redirects. */
  fetch: typeof fetch;
  publicUrl: string;
}

const TIMEOUT_MS = 10_000;

type Row = typeof schema.externalAgents.$inferSelect;
/** A wake as a webhook sends it: a test wake (ADR 0281 §5) says so. */
type SentWake = WakeView & { test?: true };

/**
 * The request a wake is sent as, signed and authenticated as its webhook's mode says (ADR 0281 §5): ADR 0281's body,
 * or the webhook's own body template filled JSON-escaped; `bearer` and `header` send the key, `hmac` signs with
 * Standard Webhooks (`webhook-id` the wake's id, one `v1,` signature per secret during a rotation's overlap, every
 * one made at the one timestamp the request carries). Null when it has no address or no secret; throws when its secret
 * doesn't open (sealed for another origin, mode or header), and `WakeBodyError` when its body template can't be filled
 * (not a JSON object, or past `WAKE_BODY_SENT_MAX_BYTES` filled).
 */
export async function webhookRequest(
  deps: Pick<ExternalWebhookDeps, "keyWrappers" | "publicUrl">,
  row: Row,
  agent: { id: string; handle: string; name: string },
  wake: SentWake,
): Promise<{ url: string; init: RequestInit } | null> {
  if (!row.webhookUrl) return null;
  // A header mode without its name never falls back to another way of sending the secret.
  if (row.webhookAuth === "header" && !row.webhookHeaderName) return null;
  // The body first: one that can't be filled sends nothing, and no secret is opened for it.
  const mcpUrl = appsUrls(deps.publicUrl).resource;
  const body = row.webhookBody
    ? renderWakeBody(row.webhookBody, {
        agent: agent.handle,
        wake_id: wake.wake_id,
        message_id: wake.message_id,
        snippet: wake.untrusted_snippet,
        mcp_url: mcpUrl,
        instructions: WAKE_INSTRUCTIONS,
      })
    : JSON.stringify({
        type: AGENT_WAKE_EVENT,
        id: wake.wake_id,
        agent,
        wake,
        mcp_url: mcpUrl,
        // What to do with it, for an agent reading this body as its whole prompt (a routine's trigger).
        instructions: WAKE_INSTRUCTIONS,
        ...(wake.test ? { test: true } : {}),
      });
  const secrets =
    row.webhookAuth === "hmac"
      ? await webhookSecretsOf(deps.keyWrappers, row)
      : [await webhookKeyOf(deps.keyWrappers, row)].filter((k): k is string => !!k);
  const key = secrets[0];
  if (!key) return null;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-agentes-wake-id": wake.wake_id,
    ...(wake.test ? { "x-agentes-test": "1" } : {}),
  };
  if (row.webhookAuth === "hmac") {
    // One timestamp for the request: each secret's signature is over the same `webhook-timestamp` it publishes.
    const nowMs = Date.now();
    const signed = secrets.map((secret) => signWebhook(secret, wake.wake_id, body, nowMs));
    const first = signed[0] as ReturnType<typeof signWebhook>;
    headers["webhook-id"] = wake.wake_id;
    headers["webhook-timestamp"] = first["webhook-timestamp"];
    headers["webhook-signature"] = signed.map((h) => h["webhook-signature"]).join(" ");
  } else if (row.webhookAuth === "header") {
    headers[(row.webhookHeaderName as string).toLowerCase()] = key;
  } else {
    headers.authorization = `Bearer ${key}`;
  }
  return {
    url: row.webhookUrl,
    init: { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) },
  };
}

/** How one webhook request went: its status, or why it never got one (`network`, `address_refused`). */
export type WebhookOutcome = { status: number; error: string | null } | { status: null; error: string; cause: unknown };

/** Sends a prepared request, reading nothing of the answer. */
export async function sendWebhookRequest(
  fetchFn: typeof fetch,
  request: { url: string; init: RequestInit },
): Promise<WebhookOutcome> {
  try {
    const res = await fetchFn(request.url, request.init);
    await res.body?.cancel().catch(() => {});
    return { status: res.status, error: res.status >= 200 && res.status < 300 ? null : `http_${res.status}` };
  } catch (error) {
    return { status: null, error: error instanceof OutboundAddressError ? "address_refused" : "network", cause: error };
  }
}

/**
 * Sends one wake to the agent's outgoing webhook (job `external_agent.webhook`): a small JSON body POSTed and
 * authenticated as its mode says (`webhookRequest`; a Grok Bot routine's webhook trigger takes `bearer`). The body
 * says what woke it and where to read it; the agent reads the message and answers through `/mcp`. A 2xx is delivered;
 * a network failure, a 408, a 429 or a 5xx is tried again by the outbox; any other answer is final. The outcome shows
 * on its settings.
 */
export async function deliverExternalWebhook(deps: ExternalWebhookDeps, agentId: string, wakeId: string) {
  const [row] = await deps.db
    .select({
      external: externalAgents,
      isExternal: agents.external,
      archivedAt: agents.archivedAt,
      handle: agents.handle,
      name: agents.name,
    })
    .from(externalAgents)
    .innerJoin(agents, eq(agents.id, externalAgents.agentId))
    .where(eq(externalAgents.agentId, agentId));
  if (!row?.isExternal || row.archivedAt || !row.external.webhookUrl) return;
  const wake = await wakeById(deps.db, wakeId);
  if (!wake || wake.agentId !== agentId) return;
  const record = (error: string | null) =>
    deps.db
      .update(externalAgents)
      .set({ webhookLastAt: new Date(), webhookLastError: error })
      .where(and(eq(externalAgents.agentId, agentId)));
  let request: Awaited<ReturnType<typeof webhookRequest>>;
  try {
    request = await webhookRequest(deps, row.external, { id: agentId, handle: row.handle, name: row.name }, wake.view);
  } catch (error) {
    // A body that can't be filled never will be: shown on its settings, not tried again.
    if (!(error instanceof WakeBodyError)) throw error;
    await record(error.reason);
    throw new PermanentJobError(`webhook ${error.reason}`);
  }
  if (!request) return;
  // Nothing leaves while the workspace is paused or being deleted, or the agent is held: the wake waits in its inbox.
  // Read now, never from a cache, and last before the send: a hold set a moment ago by another process stops it.
  if (await standingRefusal(deps.db, row.external.orgId, agentId, { fresh: true })) return;
  const out = await sendWebhookRequest(deps.fetch, request);
  await record(out.error);
  if (out.status === null) {
    if (out.error === "address_refused") throw new PermanentJobError("webhook address refused");
    throw out.cause;
  }
  const { status } = out;
  if (status >= 200 && status < 300) return;
  if (status === 408 || status === 429 || status >= 500) throw new Error(`webhook answered ${status}`);
  throw new PermanentJobError(`webhook answered ${status}`);
}
