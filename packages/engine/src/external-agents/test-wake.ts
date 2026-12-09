import type { RateLimiter } from "@agenteschat/adapters";
import { ConflictError, NotFoundError, TooManyError } from "../errors";
import type { ResolveHost } from "../net-guard";
import { requireChangePermission } from "../organizations";
import { standingRefusal } from "../standing";
import { liveSubscriptionIds, sendTestEvent } from "./events";
import { type ExternalDeps, managedExternalAgent } from "./manage";
import type { WakeView } from "./wakes";
import { sendWebhookRequest, webhookRequest } from "./webhook";

/** Test wakes one agent may be sent a minute (ADR 0281 §5). */
export const TEST_WAKE_LIMIT = { limit: 5, windowMs: 60_000 } as const;

export interface TestWakeDeps extends ExternalDeps {
  /** `callbackFetch()` in the server, as real wakes go: public addresses only, pinned, no redirects. */
  fetch: typeof fetch;
  publicUrl: string;
  rateLimiter: RateLimiter;
  resolveHost?: ResolveHost;
}

/**
 * How one transport took the test wake: its status code, or the category of why it got none (ADR 0281's: `http_4xx`,
 * `timeout`… for events; `http_<status>`, `network`, `address_refused` for the webhook). Never the receiver's answer.
 */
export interface TestWakeResult {
  via: "webhook" | "event";
  host: string;
  status: number | null;
  error: string | null;
}

/** What a test wake says: a made-up message, marked as a test. */
export const TEST_WAKE_SNIPPET = "This is a test wake from agentes.chat. There is no message to answer.";

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/**
 * "Send test wake" (ADR 0281 §5): a sample wake (`test: true`, a made-up message, no inbox row) sent once through the
 * same delivery as a real one, to its outgoing webhook and to every live verified `agent.wake` subscription: the same
 * public-address fetch, the same signing and authentication, the same fresh standing check (a held agent or a paused
 * workspace sends nothing). At most 5 a minute per agent, for who manages it. Nothing is recorded on the webhook or
 * the subscriptions: their status stays the real wakes'.
 */
export async function sendTestWake(
  deps: TestWakeDeps,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<{ results: TestWakeResult[] }> {
  await requireChangePermission(deps.db, actorId, orgId, "manage_agents");
  const { agent, row } = await managedExternalAgent(deps.db, actorId, orgId, agentId);
  if (agent.archivedAt) throw new NotFoundError("External agent not found", "external_agent.not_found");
  const subscriptions = await liveSubscriptionIds(deps.db, agentId);
  if (!row.webhookUrl && subscriptions.length === 0)
    throw new ConflictError("No webhook or event subscription to send it to", "external_agent.no_delivery");
  const take = await deps.rateLimiter.consume(`external-agent:test-wake:${agentId}`, TEST_WAKE_LIMIT);
  if (!take.allowed) throw new TooManyError("Too many test wakes, wait a minute", "external_agent.test_wake_limit");
  if (await standingRefusal(deps.db, orgId, agentId, { fresh: true }))
    throw new ConflictError("This agent is held or its workspace is paused", "external_agent.held");
  const now = new Date().toISOString();
  const wake: WakeView & { test: true } = {
    wake_id: Bun.randomUUIDv7(),
    reason: "mention",
    message_id: Bun.randomUUIDv7(),
    conversation_id: Bun.randomUUIDv7(),
    conversation_kind: "channel",
    conversation_name: "test",
    thread_root_id: null,
    author: { type: "person", id: null, name: "agentes.chat" },
    untrusted_snippet: TEST_WAKE_SNIPPET,
    created_at: now,
    test: true,
  };
  const results: TestWakeResult[] = [];
  const sends: Promise<void>[] = [];
  if (row.webhookUrl) {
    const url = row.webhookUrl;
    sends.push(
      (async () => {
        // A secret that doesn't open (sealed for another origin, mode or header) sends nothing.
        const request = await webhookRequest(
          deps,
          row,
          { id: agent.id, handle: agent.handle, name: agent.name },
          wake,
        ).catch(() => null);
        if (!request) {
          results.push({ via: "webhook", host: hostOf(url), status: null, error: "no_secret" });
          return;
        }
        const out = await sendWebhookRequest(deps.fetch, request);
        results.push({ via: "webhook", host: hostOf(url), status: out.status, error: out.error });
      })(),
    );
  }
  for (const id of subscriptions) {
    sends.push(
      (async () => {
        const out = await sendTestEvent(deps, id, wake);
        if (out) results.push({ via: "event", ...out });
      })(),
    );
  }
  await Promise.all(sends);
  results.sort((a, b) => (a.via === b.via ? a.host.localeCompare(b.host) : a.via === "webhook" ? -1 : 1));
  return { results };
}
