import { channelTopic, type PubSub, userTopic } from "@agenteschat/adapters";
import type { PageRef } from "@agenteschat/adapters/browser-device";
import { and, type Database, eq, inArray, schema } from "@agenteschat/db";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { approvalTitleIn } from "../approval-wording";
import { type ApprovalView, decideApproval, listApprovals } from "../approvals";
import { type ArtifactDeps, createFileArtifact } from "../artifacts";
import { UUID } from "../authority";
import { cancelRun } from "../cancel";
import { markChannelRead, openDm, personAgentDmKey } from "../dms";
import { NotFoundError } from "../errors";
import type { ChannelEvent } from "../events";
import { listMessages, type MessageView, postPersonMessage } from "../messages";
import { isQuietNotice } from "../notices";
import { activeRunsIn } from "../recovery";
import { keepReading } from "./device-link";
import { type BrowserDeviceRow, browserDeviceTopic, pairedBrowser } from "./devices";
import { cleanPages } from "./page-ref";

/**
 * The extension's panel as the direct conversation (ADR 0335 §1): the DM between the browser's owner and an agent they
 * gave this browser, the same one the app shows. Every call here checks that grant again, and reaches nothing else: no
 * channel, no other DM, no thread of another conversation.
 */
const { agentRuns, approvals, channels } = schema;

export interface PanelChatView {
  /** Null until the first message: the panel opens no conversation by looking. */
  channelId: string | null;
  messages: MessageView[];
  /** What the cards on these messages ask, as this person may decide them. `words`: the title in their language. */
  approvals: (ApprovalView & { words: string })[];
  /** Work this conversation shows, never a routine's in the background. */
  runs: { runId: string; status: string; startedAt: string | null; pendingMessageIds: string[] }[];
}

/** The agent must be one this browser has now: taking it off the browser ends the conversation here at once. */
export async function requireGranted(db: Database, device: BrowserDeviceRow, agentId: string) {
  const agents = UUID.test(agentId) ? (await pairedBrowser(db, device)).agents : [];
  if (!agents.some((a) => a.id === agentId)) throw new NotFoundError("Agent not found");
  return agents;
}

export async function findDm(db: Database, { orgId, ownerUserId }: BrowserDeviceRow, agentId: string) {
  const [dm] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.dmKey, personAgentDmKey(ownerUserId, agentId))));
  return dm?.id ?? null;
}

async function requireDm(db: Database, device: BrowserDeviceRow, agentId: string) {
  await requireGranted(db, device, agentId);
  const id = await findDm(db, device, agentId);
  if (!id) throw new NotFoundError("Conversation not found");
  return id;
}

/** What the agent alone reads stays out, as in the app. A watched value's news heads the answer to it here (§6). */
const shown = (meta: Record<string, unknown> | null | undefined) =>
  !isQuietNotice(meta) || (meta?.notice as { kind?: unknown } | undefined)?.kind === "page_watch";

/** One page of the conversation's main timeline, newest last. */
export async function readPanelChat(
  db: Database,
  device: BrowserDeviceRow,
  agentId: string,
  options: { before?: Date; limit?: number; locale?: AppLocale } = {},
): Promise<PanelChatView> {
  await requireGranted(db, device, agentId);
  const { orgId, ownerUserId } = device;
  const channelId = await findDm(db, device, agentId);
  if (!channelId) return { channelId, messages: [], approvals: [], runs: [] };
  const [all, active] = await Promise.all([
    listMessages(db, ownerUserId, orgId, channelId, { before: options.before, limit: options.limit ?? 40 }),
    activeRunsIn(db, orgId, channelId),
  ]);
  const messages = all.filter((m) => shown(m.meta));
  // By the card's message: a request made while a card waits joins it (`openApprovalCard`).
  const cards = messages.filter((m) => typeof m.meta?.approvalId === "string").map((m) => m.id);
  const asked = cards.length
    ? await db
        .select({ id: approvals.id })
        .from(approvals)
        .where(and(eq(approvals.orgId, orgId), inArray(approvals.messageId, cards)))
    : [];
  const asks = await listApprovals(db, ownerUserId, orgId, { ids: asked.map((a) => a.id) });
  const runs = active
    .filter((r) => !r.background && r.agentId === agentId)
    .map(({ runId, status, startedAt, pendingMessageIds }) => ({ runId, status, startedAt, pendingMessageIds }));
  const worded = asks.map((a) => ({ ...a, words: approvalTitleIn(options.locale ?? "en", a) }));
  return { channelId, messages, approvals: worded, runs };
}

/**
 * What the person typed in the panel, which is our own interface on a browser they paired: their own words
 * (`origin` `app`, ADR 0250). The pages it is about go apart from them, as outside text.
 */
export async function postPanelMessage(
  deps: Parameters<typeof postPersonMessage>[0] & { secret: string },
  device: BrowserDeviceRow,
  agentId: string,
  input: {
    body: string;
    clientId?: string;
    pages?: PageRef[];
    attachments?: string[];
    steer?: "now";
    /** The others the same request went to, each in their own conversation (ADR 0335 §7). */
    team?: string[];
    /** They want words to put in the field they are writing in (ADR 0335 §4). */
    draft?: boolean;
    /** The page beside it, as this agent's browser read it as the person sent this. */
    seen?: string;
  },
): Promise<MessageView> {
  const agents = await requireGranted(deps.db, device, agentId);
  const team = agents
    .filter((a) => a.id !== agentId && input.team?.includes(a.id))
    .map(({ id, name, role }) => ({ id, name, role }));
  const { orgId, ownerUserId } = device;
  const dm = await openDm(deps.db, ownerUserId, orgId, { agentId }, { pubsub: deps.pubsub });
  const pages = cleanPages(input.pages);
  const message = await postPersonMessage(deps, ownerUserId, orgId, dm.id, {
    body: input.body,
    clientId: input.clientId,
    attachments: input.attachments,
    steer: input.steer,
    origin: "app",
    meta: {
      // Which of their browsers has the page: another one's tabs are not what they mean.
      browser: device.id,
      ...(pages.length ? { pages } : {}),
      ...(team.length ? { team } : {}),
      ...(input.draft ? { draft: true } : {}),
    },
  });
  const [page, another] = pages;
  if (input.seen && page?.tab && !another)
    await keepReading(deps, device, { agentId, messageId: message.id, tab: page.tab, url: page.url }, input.seen);
  return message;
}

/**
 * A file for their next message to this agent: a picture of the page, or one they chose. It lands in the
 * conversation, as one attached in the app does.
 */
export async function addPanelFile(
  deps: ArtifactDeps,
  device: BrowserDeviceRow,
  agentId: string,
  file: { name: string; contentType: string; bytes: Uint8Array },
) {
  await requireGranted(deps.db, device, agentId);
  const { orgId, ownerUserId: userId } = device;
  const dm = await openDm(deps.db, userId, orgId, { agentId }, { pubsub: deps.pubsub });
  const { id, title } = await createFileArtifact(deps, { type: "person", userId }, orgId, {
    ...file,
    title: file.name,
    channelId: dm.id,
  });
  return { id, title };
}

export async function readUpPanelChat(
  { db, pubsub }: { db: Database; pubsub: PubSub },
  device: BrowserDeviceRow,
  agentId: string,
) {
  const channelId = await requireDm(db, device, agentId);
  await markChannelRead(db, device.ownerUserId, device.orgId, channelId, new Date(), pubsub);
}

/** Stop: a run of this conversation, by the app's own rule for who may stop it. */
export async function stopPanelRun(
  deps: { db: Database; pubsub: PubSub },
  device: BrowserDeviceRow,
  agentId: string,
  runId: string,
) {
  const channelId = await requireDm(deps.db, device, agentId);
  const [run] = await deps.db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, device.orgId), eq(agentRuns.id, runId), eq(agentRuns.channelId, channelId)));
  if (!run) throw new NotFoundError("Run not found");
  await cancelRun(deps, device.ownerUserId, device.orgId, runId, { chain: true });
}

/** A card of this conversation, decided as in the app: `decideApproval` says who may. */
export async function decidePanelApproval(
  deps: Parameters<typeof decideApproval>[0],
  device: BrowserDeviceRow,
  agentId: string,
  approvalId: string,
  input: { decision: "approve" | "refuse"; reason?: string },
) {
  const channelId = await requireDm(deps.db, device, agentId);
  const [asked] = await deps.db
    .select({ id: approvals.id })
    .from(approvals)
    .where(and(eq(approvals.orgId, device.orgId), eq(approvals.id, approvalId), eq(approvals.channelId, channelId)));
  if (!asked) throw new NotFoundError("Approval not found");
  return decideApproval(deps, device.ownerUserId, device.orgId, approvalId, input);
}

/** What the panel draws live. The rest of a conversation's events are the app's. */
const PANEL_EVENTS = new Set<ChannelEvent["type"]>([
  "message.created",
  "message.handled",
  "agent.run",
  "agent.thinking",
  "agent.tool",
  "agent.step",
  "agent.intent",
  "agent.typing",
  "agent.idle",
  "run.finished",
  "run.canceled",
  "approval.created",
  "approval.decided",
]);

/**
 * What happens in the conversations of this browser's agents while the panel is open, over one connection: a browser
 * keeps few to one server, and several agents can be at work at once. `ended` fires when the browser's grants or its
 * connection changed: the panel asks again, and that request is checked from the start.
 */
export async function followPanelChats(
  { db, pubsub }: { db: Database; pubsub: PubSub },
  device: BrowserDeviceRow,
  listener: { event: (agentId: string, event: ChannelEvent) => void; ended: () => void },
): Promise<() => void> {
  const { orgId, ownerUserId, id } = device;
  const { agents } = await pairedBrowser(db, device);
  const agentOf = new Map(agents.map((a) => [personAgentDmKey(ownerUserId, a.id), a.id]));
  const theirs = async () =>
    agentOf.size
      ? await db
          .select({ id: channels.id, key: channels.dmKey })
          .from(channels)
          .where(and(eq(channels.orgId, orgId), inArray(channels.dmKey, [...agentOf.keys()])))
      : [];
  const rows = await theirs();
  const offs = rows.map((dm) =>
    pubsub.subscribe(channelTopic(dm.id), (raw) => {
      const event = raw as unknown as ChannelEvent;
      const agentId = agentOf.get(dm.key ?? "");
      if (
        agentId &&
        PANEL_EVENTS.has(event.type) &&
        !("background" in event && event.background) &&
        !(event.type === "message.created" && !shown(event.message?.meta))
      )
        listener.event(agentId, event);
    }),
  );
  offs.push(
    pubsub.subscribe(browserDeviceTopic(id), ({ type }) => {
      if (type === "changed") listener.ended();
    }),
  );
  // A first conversation with one of them, opened in the app: the panel asks again and follows that one too.
  if (rows.length < agentOf.size)
    offs.push(
      pubsub.subscribe(userTopic(orgId, ownerUserId), async ({ type }) => {
        if (type === "channels.changed" && (await theirs().catch(() => rows)).length > rows.length) listener.ended();
      }),
    );
  return () => {
    for (const off of offs) off();
  };
}
