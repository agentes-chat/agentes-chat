import { randomBytes } from "node:crypto";
import type { PubSub } from "@agenteschat/adapters";
import { and, count, type Database, desc, eq, gt, inArray, isNotNull, isNull, schema } from "@agenteschat/db";
import type { AgentAppearance } from "./appearance";
import { canTalkTo, speakerFor } from "./audience";
import { recordAudit } from "./audit";
import { openPersonAgentDm } from "./dms";
import { ForbiddenError, isUniqueViolation, NotFoundError, ValidationError } from "./errors";
import { formatUserCode, generateUserCode, normalizeUserCode } from "./machine-device";
import { sha256Hex } from "./machines";
import { type NotificationDeps, notify, resolveNotifications } from "./notifications";
import { getMembership, requireActiveMembership } from "./organizations";
import { isRightHand, RIGHT_HAND_DEFAULTS } from "./right-hand";
import { lodiFor } from "./right-hand-proactive";
import { withoutTrailingSlashes } from "./url-text";

const { agents, gadgets, gadgetInvites, gadgetPairCodes, notifications, organizations, users } = schema;

/**
 * Voice gadgets: a small device with a screen, a microphone and a speaker that talks, for one person, to the agents
 * they may talk to (their right hand first, ADR 0137), each in the person's own DM with that agent. Pairing works like
 * connecting a computer (ADR 0036 §5): the gadget asks for a code and shows it with a QR code to `/conectar-charm`, the
 * person signed in there compares it and accepts, and the gadget polls until it gets its token (`agg_…`), once. Only
 * the token's SHA-256 is stored.
 *
 * Without the QR code, like pairing a TV: the person types the code the Charm shows into "Connect a Charm" in the app,
 * or, with that window open (`openGadgetInvite`), presses "Ask to connect" on the Charm (`askGadgetPairing`): a Charm
 * that asks from the same network as that window reaches that person alone, notified to compare the code and accept.
 * Nobody else is ever asked: on another network the Charm says to type its code (ADR 0295).
 */

export const GADGET_TOKEN_PREFIX = "agg_";
export const GADGET_CODE_TTL_MS = 10 * 60_000;
export const GADGET_POLL_INTERVAL_S = 3;
export const GADGET_MAX_PENDING_PER_IP = 10;
/** Long enough to install the firmware and set the Wi-Fi up with "Connect a Charm" open. */
export const GADGET_INVITE_TTL_MS = 30 * 60_000;
/** Topic that closes a removed gadget's socket on whichever replica holds it. */
export const GADGET_CONTROL_TOPIC = "gadgets:control";

const POLL_SLACK_MS = 750;

export type GadgetRow = typeof gadgets.$inferSelect;

export interface GadgetDeps {
  db: Database;
  pubsub?: PubSub;
  now?: () => Date;
}

const nowOf = (deps: { now?: () => Date }) => deps.now?.() ?? new Date();
/** Text a gadget sent, without control characters, trimmed and capped. */
const clean = (s: string | undefined, max: number) =>
  [...(s ?? "")]
    .filter((ch) => ch.charCodeAt(0) >= 0x20)
    .join("")
    .trim()
    .slice(0, max);

export const generateGadgetToken = () => `${GADGET_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;

export class GadgetCodeLimitError extends Error {
  constructor() {
    super("Too many pending pairing codes from this address. Wait a few minutes and try again.");
    this.name = "GadgetCodeLimitError";
  }
}

const notFound = () =>
  new NotFoundError("This code is unknown or expired. Start again on the gadget.", "gadget.code_not_found");

// ---- invitations ----------------------------------------------------------

export interface GadgetInvite {
  expiresAt: string;
}

/**
 * The internet a request came from, as "Ask to connect" compares a Charm with the person waiting for it: an IPv4
 * address as it is (a home's one public address), an IPv6 one cut to its /64 (one home network, where each device picks
 * its own address and changes it often). A home with both reaches a server by either: the Charm asks over each it has.
 */
export function publicNetworkOf(ip: string): string {
  const address = ip
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (mapped?.[1]) return mapped[1];
  if (!address.includes(":")) return address.slice(0, 100);
  const [head = "", tail = ""] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = address.includes("::")
    ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
    : left;
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return address.slice(0, 100);
  return `${groups
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(":")}::/64`;
}

/**
 * `POST …/gadgets/invites`, when the person opens "Connect a Charm": they wait for their own Charm in this workspace,
 * from the network they are on. One per person and workspace: opening the window again moves it to where and when
 * they are now. Refused up front when the workspace's assistant can't talk to them, as accepting would be.
 */
export async function openGadgetInvite(
  deps: GadgetDeps,
  actorId: string,
  orgId: string,
  requesterIp: string,
): Promise<GadgetInvite> {
  await requireActiveMembership(deps.db, actorId, orgId);
  if (!(await lodiFor(deps.db, orgId, actorId))) {
    throw new ValidationError("This workspace's assistant can't talk to you right now.", "gadget.no_right_hand");
  }
  const now = nowOf(deps);
  const expiresAt = new Date(now.getTime() + GADGET_INVITE_TTL_MS);
  const values = { requesterIp: publicNetworkOf(requesterIp), expiresAt, createdAt: now };
  const [moved] = await deps.db
    .update(gadgetInvites)
    .set(values)
    .where(
      and(
        eq(gadgetInvites.userId, actorId),
        eq(gadgetInvites.orgId, orgId),
        isNull(gadgetInvites.usedAt),
        gt(gadgetInvites.expiresAt, now),
      ),
    )
    .returning({ id: gadgetInvites.id });
  if (!moved) await deps.db.insert(gadgetInvites).values({ orgId, userId: actorId, ...values });
  await settleStaleRequests(deps, actorId, orgId);
  return { expiresAt: expiresAt.toISOString() };
}

// ---- pairing --------------------------------------------------------------

export interface GadgetStartInput {
  model?: string;
  firmware?: string;
}

/** `POST /api/gadgets/pair` (no session): a new code for the gadget. */
export async function startGadgetPairing(
  deps: GadgetDeps & { publicUrl: string },
  input: GadgetStartInput,
  requesterIp: string,
) {
  const now = nowOf(deps);
  const ip = requesterIp.slice(0, 100);
  const [pending] = await deps.db
    .select({ n: count() })
    .from(gadgetPairCodes)
    .where(
      and(
        eq(gadgetPairCodes.requesterIp, ip),
        eq(gadgetPairCodes.status, "pending"),
        gt(gadgetPairCodes.expiresAt, now),
      ),
    );
  if (Number(pending?.n ?? 0) >= GADGET_MAX_PENDING_PER_IP) throw new GadgetCodeLimitError();
  const deviceCode = randomBytes(32).toString("base64url");
  for (let attempt = 0; ; attempt++) {
    const userCode = generateUserCode();
    try {
      await deps.db.insert(gadgetPairCodes).values({
        deviceCodeHash: sha256Hex(deviceCode),
        userCode,
        model: clean(input.model, 80),
        firmware: clean(input.firmware, 40),
        requesterIp: ip,
        expiresAt: new Date(now.getTime() + GADGET_CODE_TTL_MS),
        createdAt: now,
      });
      return {
        deviceCode,
        userCode,
        verificationUrl: `${withoutTrailingSlashes(deps.publicUrl)}/conectar-charm?code=${userCode}`,
        expiresIn: GADGET_CODE_TTL_MS / 1000,
        interval: GADGET_POLL_INTERVAL_S,
      };
    } catch (error) {
      if (!isUniqueViolation(error) || attempt >= 4) throw error;
    }
  }
}

/**
 * What "Ask to connect" on the Charm got: `asked` names who was notified (the Charm says so on its screen); `nobody`
 * means no one waits with "Connect a Charm" open on the Charm's network, and the Charm says to type its code there.
 */
export type GadgetAskOutcome = { asked: string } | { asked: null };

/**
 * `POST /api/gadgets/pair/ask` (no session): "Ask to connect" on a Charm showing its code. The person who opened
 * "Connect a Charm" on the same network last (`openGadgetInvite`) is asked, once per code: asking again names them
 * again. Null when the code is unknown, answered or expired: the Charm asks for a new one.
 */
export async function askGadgetPairing(
  deps: GadgetDeps,
  deviceCode: string,
  requesterIp: string,
): Promise<GadgetAskOutcome | null> {
  const now = nowOf(deps);
  const [code] = await deps.db
    .select()
    .from(gadgetPairCodes)
    .where(
      and(
        eq(gadgetPairCodes.deviceCodeHash, sha256Hex(deviceCode)),
        eq(gadgetPairCodes.status, "pending"),
        gt(gadgetPairCodes.expiresAt, now),
      ),
    );
  if (!code) return null;
  const askedOf = async (userId: string) => {
    const [person] = await deps.db.select({ name: users.name }).from(users).where(eq(users.id, userId));
    return { asked: firstName(person?.name ?? "") };
  };
  if (code.inviteId) {
    const [invite] = await deps.db
      .select({ userId: gadgetInvites.userId })
      .from(gadgetInvites)
      .where(eq(gadgetInvites.id, code.inviteId));
    return invite ? askedOf(invite.userId) : { asked: null };
  }
  const [waiting] = await deps.db
    .select({ id: gadgetInvites.id })
    .from(gadgetInvites)
    .where(
      and(
        eq(gadgetInvites.requesterIp, publicNetworkOf(requesterIp)),
        isNull(gadgetInvites.usedAt),
        gt(gadgetInvites.expiresAt, now),
      ),
    )
    .orderBy(desc(gadgetInvites.createdAt))
    .limit(1);
  if (!waiting) return { asked: null };
  const invite = await deps.db.transaction(async (tx) => {
    const [taken] = await tx
      .update(gadgetInvites)
      .set({ usedAt: now })
      .where(and(eq(gadgetInvites.id, waiting.id), isNull(gadgetInvites.usedAt)))
      .returning();
    if (!taken) return null;
    const [linked] = await tx
      .update(gadgetPairCodes)
      .set({ inviteId: taken.id })
      .where(and(eq(gadgetPairCodes.id, code.id), isNull(gadgetPairCodes.inviteId)))
      .returning({ id: gadgetPairCodes.id });
    if (!linked) throw new Error("gadget pair code already asked");
    return taken;
  });
  if (!invite) return { asked: null };
  await notifyGadgetPairRequest(deps, code, invite);
  return askedOf(invite.userId);
}

/** The first word of a name, for the Charm's small screen ("Pedido enviado a Ana"). */
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

const pairRequestKey = (pairCodeId: string) => `gadget_pair_request:${pairCodeId}`;

/** The person waiting for a Charm hears that it asks to connect, with the code to compare. */
async function notifyGadgetPairRequest(
  deps: GadgetDeps,
  code: typeof gadgetPairCodes.$inferSelect,
  invite: typeof gadgetInvites.$inferSelect,
) {
  await notify(deps, {
    orgId: invite.orgId,
    userIds: [invite.userId],
    kind: "gadget_pair_request",
    groupKey: pairRequestKey(code.id),
    waiting: true,
    source: { label: code.model || "Charm" },
    latest: { title: formatUserCode(code.userCode), ...(code.requesterIp ? { ip: code.requesterIp } : {}) },
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The person's requests from Charms whose code no longer stands (answered, refused, run out, or left behind when the
 * Charm took a newer code: restarted, left the screen, got its server again): their waiting rows in the inbox are done.
 * A Charm that moves on says nothing of the code it leaves, so this runs when the person looks, as Connect a Charm
 * opens and when a request they open is gone: an old request never shows as waiting, nor opens a window.
 */
async function settleStaleRequests(deps: GadgetDeps, actorId: string, orgId?: string) {
  const open = await deps.db
    .select({ id: notifications.id, orgId: notifications.orgId, groupKey: notifications.groupKey })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, actorId),
        eq(notifications.kind, "gadget_pair_request"),
        isNull(notifications.doneAt),
        orgId ? eq(notifications.orgId, orgId) : undefined,
      ),
    );
  const codeOf = (groupKey: string) => groupKey.slice(pairRequestKey("").length);
  const ids = open.map((n) => codeOf(n.groupKey)).filter((id) => UUID.test(id));
  const standing = new Set(
    ids.length === 0
      ? []
      : (
          await deps.db
            .select({ id: gadgetPairCodes.id })
            .from(gadgetPairCodes)
            .where(
              and(
                inArray(gadgetPairCodes.id, ids),
                eq(gadgetPairCodes.status, "pending"),
                gt(gadgetPairCodes.expiresAt, nowOf(deps)),
              ),
            )
        ).map((c) => c.id),
  );
  for (const n of open) {
    if (!standing.has(codeOf(n.groupKey))) await resolveNotifications(deps, n.orgId, { ids: [n.id] }).catch(() => 0);
  }
}

/** The request was answered or ran out: its row in the inbox is done. */
async function settlePairRequest(deps: GadgetDeps, code: { id: string; inviteId: string | null }) {
  if (!code.inviteId) return;
  const [invite] = await deps.db
    .select({ orgId: gadgetInvites.orgId })
    .from(gadgetInvites)
    .where(eq(gadgetInvites.id, code.inviteId));
  if (invite) await resolveNotifications(deps, invite.orgId, { groupKey: pairRequestKey(code.id) }).catch(() => 0);
}

export type GadgetTokenError = "authorization_pending" | "slow_down" | "access_denied" | "expired_token";

export type GadgetTokenResult =
  | { ok: true; token: string; gadgetId: string; org: { id: string; name: string }; person: string }
  | { ok: false; error: GadgetTokenError };

/** `POST /api/gadgets/pair/token` (no session): the gadget's poll. Confirmed: its token, once. */
export async function pollGadgetPairing(deps: GadgetDeps, deviceCode: string): Promise<GadgetTokenResult> {
  const now = nowOf(deps);
  const [row] = await deps.db
    .select()
    .from(gadgetPairCodes)
    .where(eq(gadgetPairCodes.deviceCodeHash, sha256Hex(deviceCode)));
  if (!row || row.status === "redeemed") return { ok: false, error: "expired_token" };
  if (row.status === "denied") return { ok: false, error: "access_denied" };
  if (row.expiresAt.getTime() <= now.getTime()) {
    // Confirmed but never collected: that gadget can never connect.
    if (row.status === "confirmed" && row.gadgetId) {
      await deps.db.update(gadgets).set({ deletedAt: now }).where(eq(gadgets.id, row.gadgetId));
    }
    await settlePairRequest(deps, row);
    return { ok: false, error: "expired_token" };
  }
  if (row.status === "pending") {
    const early =
      row.lastPolledAt !== null &&
      now.getTime() - row.lastPolledAt.getTime() < GADGET_POLL_INTERVAL_S * 1000 - POLL_SLACK_MS;
    await deps.db.update(gadgetPairCodes).set({ lastPolledAt: now }).where(eq(gadgetPairCodes.id, row.id));
    return { ok: false, error: early ? "slow_down" : "authorization_pending" };
  }
  const token = generateGadgetToken();
  const issued = await deps.db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(gadgetPairCodes)
      .set({ status: "redeemed", lastPolledAt: now })
      .where(and(eq(gadgetPairCodes.id, row.id), eq(gadgetPairCodes.status, "confirmed")))
      .returning();
    if (!claimed?.gadgetId) return null;
    const [gadget] = await tx
      .update(gadgets)
      .set({ tokenHash: sha256Hex(token) })
      .where(and(eq(gadgets.id, claimed.gadgetId), isNull(gadgets.deletedAt)))
      .returning();
    if (!gadget) return null;
    const [org] = await tx
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, gadget.orgId));
    const [person] = await tx.select({ name: users.name }).from(users).where(eq(users.id, gadget.userId));
    return { gadget, org: org ?? { id: gadget.orgId, name: "" }, person: person?.name ?? "" };
  });
  if (!issued) return { ok: false, error: "expired_token" };
  await recordAudit(deps.db, {
    orgId: issued.gadget.orgId,
    actor: { type: "person", id: issued.gadget.userId },
    action: "gadget.paired",
    target: { type: "gadget", id: issued.gadget.id },
    details: { name: issued.gadget.name, model: issued.gadget.model, firmware: issued.gadget.firmware },
  });
  return { ok: true, token, gadgetId: issued.gadget.id, org: issued.org, person: issued.person };
}

async function pendingCode(db: Database, userCode: string, now: Date) {
  const [row] = await db
    .select()
    .from(gadgetPairCodes)
    .where(
      and(
        eq(gadgetPairCodes.userCode, normalizeUserCode(userCode)),
        eq(gadgetPairCodes.status, "pending"),
        gt(gadgetPairCodes.expiresAt, now),
      ),
    );
  return row ?? null;
}

/**
 * What the confirm page shows (`GET /api/app/gadgets/pair/{userCode}`), for any signed-in person. A Charm that came
 * with an invitation names the workspace it is for (`invitedOrgId`) to that invitation's person only, so the page picks
 * it.
 */
export async function getGadgetPairing(deps: GadgetDeps, userCode: string, actorId?: string) {
  const row = await pendingCode(deps.db, userCode, nowOf(deps));
  if (!row) {
    if (actorId) await settleStaleRequests(deps, actorId);
    throw notFound();
  }
  const [invite] = row.inviteId
    ? await deps.db
        .select({ orgId: gadgetInvites.orgId, userId: gadgetInvites.userId })
        .from(gadgetInvites)
        .where(eq(gadgetInvites.id, row.inviteId))
    : [];
  return {
    userCode: formatUserCode(row.userCode),
    model: row.model,
    firmware: row.firmware,
    expiresAt: row.expiresAt.toISOString(),
    invitedOrgId: invite && invite.userId === actorId ? invite.orgId : null,
  };
}

/**
 * The person accepts the code they compared on the gadget's screen, for one of their organizations: the gadget will
 * speak for them to that workspace's right hand. Refused when the right hand may not talk to them.
 */
export async function confirmGadgetPairing(
  deps: GadgetDeps,
  actorId: string,
  orgId: string,
  userCode: string,
  name?: string,
) {
  await requireActiveMembership(deps.db, actorId, orgId);
  const now = nowOf(deps);
  const pending = await pendingCode(deps.db, userCode, now);
  if (!pending) throw notFound();
  if (pending.inviteId) {
    const [invite] = await deps.db.select().from(gadgetInvites).where(eq(gadgetInvites.id, pending.inviteId));
    if (invite && (invite.userId !== actorId || invite.orgId !== orgId)) {
      throw new ForbiddenError(
        "This Charm asked someone else, or for another workspace: only the person it asked can accept it.",
        "gadget.invited_elsewhere",
      );
    }
  }
  const lodi = await lodiFor(deps.db, orgId, actorId);
  if (!lodi) {
    throw new ValidationError("This workspace's assistant can't talk to you right now.", "gadget.no_right_hand");
  }
  const gadget = await deps.db.transaction(async (tx) => {
    const [made] = await tx
      .insert(gadgets)
      .values({
        orgId,
        userId: actorId,
        name: clean(name, 60) || "Charm",
        model: pending.model,
        firmware: pending.firmware,
        createdAt: now,
      })
      .returning();
    if (!made) throw notFound();
    const [claimed] = await tx
      .update(gadgetPairCodes)
      .set({ status: "confirmed", orgId, userId: actorId, gadgetId: made.id, decidedAt: now })
      .where(and(eq(gadgetPairCodes.id, pending.id), eq(gadgetPairCodes.status, "pending")))
      .returning({ id: gadgetPairCodes.id });
    if (!claimed) throw notFound();
    return made;
  });
  await settlePairRequest(deps, pending);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "gadget.connected",
    target: { type: "gadget", id: gadget.id },
    details: { name: gadget.name, model: gadget.model, firmware: gadget.firmware },
  });
  return gadgetView(gadget);
}

/** "Não fui eu": the gadget's next poll gets `access_denied`. */
export async function denyGadgetPairing(deps: GadgetDeps, actorId: string, userCode: string) {
  const now = nowOf(deps);
  const [denied] = await deps.db
    .update(gadgetPairCodes)
    .set({ status: "denied", userId: actorId, decidedAt: now })
    .where(
      and(
        eq(gadgetPairCodes.userCode, normalizeUserCode(userCode)),
        eq(gadgetPairCodes.status, "pending"),
        gt(gadgetPairCodes.expiresAt, now),
      ),
    )
    .returning({ id: gadgetPairCodes.id, inviteId: gadgetPairCodes.inviteId });
  if (!denied) throw notFound();
  await settlePairRequest(deps, denied);
}

// ---- gadgets --------------------------------------------------------------

/** How an update the person asked for from the app is going, as the gadget last said. */
export interface GadgetUpdateStatus {
  /** `asked`: sent to the gadget; `installing`; `busy`: in a conversation; `failed`: `text` says why. */
  state: "asked" | "installing" | "busy" | "failed";
  version: string;
  text: string;
  at: string;
}

/** The board of gadgets that connected before firmware named its board: they were all this one. */
export const GADGET_FIRST_BOARD = "waveshare-154";

/** A board name as firmware sends it: lowercase letters, digits and dashes. Anything else reads as unknown. */
export function cleanBoard(board: unknown): string {
  return typeof board === "string" && /^[a-z0-9][a-z0-9-]{0,47}$/.test(board) ? board : "";
}

/** The board a gadget's firmware file must be built for. */
export const gadgetBoard = (g: { board: string }) => g.board || GADGET_FIRST_BOARD;

export interface GadgetView {
  id: string;
  name: string;
  model: string;
  firmware: string;
  /** Its board (`waveshare-154`, `spotpear-154-muma`…): the firmware it may install is the one built for it. */
  board: string;
  lastSeenAt: string | null;
  createdAt: string;
  /** Heard from in the last few minutes (it says hello and sends its numbers every minute while connected). */
  online: boolean;
  update: GadgetUpdateStatus | null;
  /** Its firmware knows "Find device" (it said so in its hello): older ones are told to update instead. */
  canFind: boolean;
  /** The sound the person asked for to find it, while it lasts. */
  find: GadgetFindStatus | null;
}

/** A connected gadget sends its numbers every minute: past this it is off, asleep without Wi-Fi or away. */
export const GADGET_ONLINE_MS = 150_000;

/**
 * The last update status of each gadget, kept by the server process its socket lives on. A status older than
 * `GADGET_UPDATE_KEEP_MS` is dropped: by then the gadget came back on the new version or the person sees it failed.
 */
const updates = new Map<string, GadgetUpdateStatus>();
const GADGET_UPDATE_KEEP_MS = 15 * 60_000;

export function noteGadgetUpdate(gadgetId: string, status: Omit<GadgetUpdateStatus, "at">, now = new Date()) {
  // The gadget's own reports name no version: they keep the one the app asked for.
  const version = status.version || updates.get(gadgetId)?.version || "";
  updates.set(gadgetId, { ...status, version, at: now.toISOString() });
}

function updateOf(g: GadgetRow, now: Date): GadgetUpdateStatus | null {
  const u = updates.get(g.id);
  if (!u) return null;
  // Back on the version it was asked to install: done.
  if (now.getTime() - Date.parse(u.at) > GADGET_UPDATE_KEEP_MS || g.firmware === u.version) {
    updates.delete(g.id);
    return null;
  }
  return u;
}

export const gadgetView = (g: GadgetRow, now = new Date()): GadgetView => ({
  id: g.id,
  name: g.name,
  model: g.model,
  firmware: g.firmware,
  board: gadgetBoard(g),
  lastSeenAt: g.lastSeenAt?.toISOString() ?? null,
  createdAt: g.createdAt.toISOString(),
  online: !!g.lastSeenAt && now.getTime() - g.lastSeenAt.getTime() < GADGET_ONLINE_MS,
  update: updateOf(g, now),
  canFind: gadgetCan(g.id, GADGET_FEATURE_FIND),
  find: findOf(g.id, now),
});

/** What a gadget's firmware can do beyond the basics, as its hello says (`features`): the app offers only these. */
export const GADGET_FEATURE_FIND = "find";

/** The features each gadget announced when it connected, kept by the process its socket lives on. */
const features = new Map<string, ReadonlySet<string>>();

/** The socket's side: a gadget said hello with these features (`[]` for firmware that predates them). */
export function noteGadgetFeatures(gadgetId: string, list: readonly string[]) {
  features.set(gadgetId, new Set(list));
}

/** Whether the gadget announced `feature` when it last connected to this process. */
export const gadgetCan = (gadgetId: string, feature: string) => features.get(gadgetId)?.has(feature) ?? false;

/**
 * "Find device": the gadget beeps loudly until it is found, and stops by itself after this long (it says so on its
 * screen). The app follows it: `asked` was sent, `ringing` the gadget confirmed it is sounding.
 */
export const GADGET_FIND_SECONDS = 120;
/** A find the gadget never reported over is dropped from the app after its limit plus this slack. */
const GADGET_FIND_SLACK_MS = 30_000;

export interface GadgetFindStatus {
  state: "asked" | "ringing";
  at: string;
}

const finds = new Map<string, GadgetFindStatus>();

function findOf(gadgetId: string, now: Date): GadgetFindStatus | null {
  const f = finds.get(gadgetId);
  if (!f) return null;
  if (now.getTime() - Date.parse(f.at) > GADGET_FIND_SECONDS * 1000 + GADGET_FIND_SLACK_MS) {
    finds.delete(gadgetId);
    return null;
  }
  return f;
}

/** The socket's side: the gadget is sounding (`ringing`) or stopped, by touch, a button, its time limit or the app. */
export function noteGadgetFind(gadgetId: string, state: "ringing" | "stopped", now = new Date()) {
  if (state === "stopped") finds.delete(gadgetId);
  else finds.set(gadgetId, { state, at: finds.get(gadgetId)?.at ?? now.toISOString() });
}

/** The person's own gadgets in this organization. */
export async function listGadgets(db: Database, actorId: string, orgId: string): Promise<GadgetView[]> {
  await requireActiveMembership(db, actorId, orgId);
  const rows = await db
    .select()
    .from(gadgets)
    .where(and(eq(gadgets.orgId, orgId), eq(gadgets.userId, actorId), isNull(gadgets.deletedAt)));
  const now = new Date();
  return rows.map((g) => gadgetView(g, now));
}

/**
 * The person's "Atualizar" on their gadget: their own confirmation, so the gadget installs `version` without asking
 * again (it still refuses on a low battery or mid-conversation and says so). Updates are never automatic.
 */
export async function requestGadgetUpdate(
  deps: GadgetDeps,
  actorId: string,
  orgId: string,
  gadgetId: string,
  version: string,
) {
  await requireActiveMembership(deps.db, actorId, orgId);
  const [gadget] = await deps.db
    .select()
    .from(gadgets)
    .where(
      and(eq(gadgets.id, gadgetId), eq(gadgets.orgId, orgId), eq(gadgets.userId, actorId), isNull(gadgets.deletedAt)),
    );
  if (!gadget) throw new NotFoundError("Gadget not found", "gadget.not_found");
  const now = nowOf(deps);
  if (!gadget.lastSeenAt || now.getTime() - gadget.lastSeenAt.getTime() >= GADGET_ONLINE_MS)
    throw new ValidationError("The gadget is not connected", "gadget.offline");
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "gadget.update_requested",
    target: { type: "gadget", id: gadgetId },
    details: { from: gadget.firmware, to: version },
  });
  noteGadgetUpdate(gadgetId, { state: "asked", version, text: "" }, now);
  await deps.pubsub?.publish(GADGET_CONTROL_TOPIC, { type: "gadget.update", gadgetId, version });
}

/** The person's connected gadget, or the error to tell them why it can't be reached. */
async function ownConnectedGadget(deps: GadgetDeps, actorId: string, orgId: string, gadgetId: string) {
  await requireActiveMembership(deps.db, actorId, orgId);
  const [gadget] = await deps.db
    .select()
    .from(gadgets)
    .where(
      and(eq(gadgets.id, gadgetId), eq(gadgets.orgId, orgId), eq(gadgets.userId, actorId), isNull(gadgets.deletedAt)),
    );
  if (!gadget) throw new NotFoundError("Gadget not found", "gadget.not_found");
  const now = nowOf(deps);
  if (!gadget.lastSeenAt || now.getTime() - gadget.lastSeenAt.getTime() >= GADGET_ONLINE_MS)
    throw new ValidationError("The gadget is not connected", "gadget.offline");
  return gadget;
}

/**
 * The person's "Encontrar dispositivo": their gadget sounds loudly until they find it (in the bag, a drawer) or stop
 * it, here or on the gadget. Only their own, connected, with firmware that knows the frame: older firmware is told
 * to update instead. The gadget's screen says who is looking for it.
 */
export async function requestGadgetFind(deps: GadgetDeps, actorId: string, orgId: string, gadgetId: string) {
  const gadget = await ownConnectedGadget(deps, actorId, orgId, gadgetId);
  if (!gadgetCan(gadgetId, GADGET_FEATURE_FIND))
    throw new ValidationError("This gadget's firmware can't be found by sound: update it", "gadget.find_unsupported");
  const [person] = await deps.db.select({ name: users.name }).from(users).where(eq(users.id, actorId));
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "gadget.find_requested",
    target: { type: "gadget", id: gadget.id },
    details: { name: gadget.name },
  });
  finds.set(gadgetId, { state: "asked", at: nowOf(deps).toISOString() });
  await deps.pubsub?.publish(GADGET_CONTROL_TOPIC, {
    type: "gadget.find",
    gadgetId,
    who: firstName(person?.name ?? ""),
    seconds: GADGET_FIND_SECONDS,
  });
}

/**
 * "Parar" in the app. It works even if the gadget has gone offline since: the app's state ends and the stop is sent
 * to whichever socket holds it (the gadget stops itself at its time limit anyway).
 */
export async function stopGadgetFind(deps: GadgetDeps, actorId: string, orgId: string, gadgetId: string) {
  await requireActiveMembership(deps.db, actorId, orgId);
  const [gadget] = await deps.db
    .select()
    .from(gadgets)
    .where(
      and(eq(gadgets.id, gadgetId), eq(gadgets.orgId, orgId), eq(gadgets.userId, actorId), isNull(gadgets.deletedAt)),
    );
  if (!gadget) throw new NotFoundError("Gadget not found", "gadget.not_found");
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "gadget.find_stopped",
    target: { type: "gadget", id: gadget.id },
    details: { name: gadget.name },
  });
  finds.delete(gadgetId);
  await deps.pubsub?.publish(GADGET_CONTROL_TOPIC, { type: "gadget.find.stop", gadgetId });
}

/** What a gadget's screen showed when its person asked: a PNG, and whether the panel was off (the last picture). */
export interface GadgetScreen {
  png: Uint8Array;
  at: number;
  asleep: boolean;
}

/**
 * The last picture of each gadget's screen, kept where its socket is, and who waits for the next one. The gadget
 * sends one only when asked (nothing runs on it otherwise), so this stays empty until someone looks.
 */
const screens = new Map<string, GadgetScreen>();
const screenWaiters = new Map<string, Set<(shot: GadgetScreen | Error) => void>>();
const SCREEN_WAIT_MS = 8_000;

/** The socket's side: a picture arrived, or the gadget said why it could not send one. */
export function noteGadgetScreen(gadgetId: string, shot: GadgetScreen | Error) {
  if (!(shot instanceof Error)) screens.set(gadgetId, shot);
  const waiting = screenWaiters.get(gadgetId);
  screenWaiters.delete(gadgetId);
  for (const done of waiting ?? []) done(shot);
}

/**
 * A picture of what the person's gadget shows now, to check a screen's layout or document it. Answered by the
 * replica holding the gadget's socket; elsewhere it waits and says the gadget did not answer.
 */
export async function requestGadgetScreen(
  deps: GadgetDeps,
  actorId: string,
  orgId: string,
  gadgetId: string,
): Promise<GadgetScreen> {
  await requireActiveMembership(deps.db, actorId, orgId);
  const [gadget] = await deps.db
    .select()
    .from(gadgets)
    .where(
      and(eq(gadgets.id, gadgetId), eq(gadgets.orgId, orgId), eq(gadgets.userId, actorId), isNull(gadgets.deletedAt)),
    );
  if (!gadget) throw new NotFoundError("Gadget not found", "gadget.not_found");
  const now = nowOf(deps);
  if (!gadget.lastSeenAt || now.getTime() - gadget.lastSeenAt.getTime() >= GADGET_ONLINE_MS)
    throw new ValidationError("The gadget is not connected", "gadget.offline");
  const next = new Promise<GadgetScreen>((resolve, reject) => {
    const done = (shot: GadgetScreen | Error) => {
      clearTimeout(timer);
      if (shot instanceof Error) reject(shot);
      else resolve(shot);
    };
    const timer = setTimeout(() => {
      screenWaiters.get(gadgetId)?.delete(done);
      reject(new ValidationError("The gadget did not send its screen", "gadget.screen_timeout"));
    }, SCREEN_WAIT_MS);
    const set = screenWaiters.get(gadgetId) ?? new Set();
    set.add(done);
    screenWaiters.set(gadgetId, set);
  });
  await deps.pubsub?.publish(GADGET_CONTROL_TOPIC, { type: "gadget.screen", gadgetId });
  return next;
}

/** Removes the person's gadget: its token stops working and its socket closes. */
export async function removeGadget(deps: GadgetDeps, actorId: string, orgId: string, gadgetId: string) {
  await requireActiveMembership(deps.db, actorId, orgId);
  const [removed] = await deps.db
    .update(gadgets)
    .set({ deletedAt: nowOf(deps), tokenHash: null })
    .where(
      and(eq(gadgets.id, gadgetId), eq(gadgets.orgId, orgId), eq(gadgets.userId, actorId), isNull(gadgets.deletedAt)),
    )
    .returning();
  if (!removed) throw new NotFoundError("Gadget not found", "gadget.not_found");
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "gadget.removed",
    target: { type: "gadget", id: gadgetId },
    details: { name: removed.name },
  });
  await deps.pubsub?.publish(GADGET_CONTROL_TOPIC, { type: "gadget.revoke", gadgetId }).catch(() => undefined);
}

/** The gadget a token belongs to, while it is not removed and its person still belongs to the organization. */
export async function authenticateGadget(db: Database, token: string): Promise<GadgetRow | null> {
  if (!token.startsWith(GADGET_TOKEN_PREFIX)) return null;
  const [gadget] = await db
    .select()
    .from(gadgets)
    .where(and(eq(gadgets.tokenHash, sha256Hex(token)), isNull(gadgets.deletedAt)));
  if (!gadget) return null;
  const membership = await getMembership(db, gadget.userId, gadget.orgId);
  return membership ? gadget : null;
}

export async function touchGadget(db: Database, gadgetId: string, info: { firmware?: string; board?: string }) {
  const board = cleanBoard(info.board);
  await db
    .update(gadgets)
    .set({
      lastSeenAt: new Date(),
      ...(info.firmware ? { firmware: clean(info.firmware, 40) } : {}),
      ...(board ? { board } : {}),
    })
    .where(eq(gadgets.id, gadgetId));
}

export interface GadgetPeer {
  agentId: string;
  name: string;
  appearance: AgentAppearance;
  /** The workspace's right hand (ADR 0137): the gadget starts on it. */
  rightHand: boolean;
}

const lookOf = (a: { appearance?: unknown }) => (a.appearance as AgentAppearance | null | undefined) ?? undefined;

/**
 * The agents the gadget may talk to: every agent of its workspace its person may talk to, as in the app, the right
 * hand first. The person picks one on the gadget and speaks to it directly, in their own DM with it: nothing goes
 * through the right hand, so no other agent spends a turn passing it on.
 */
export async function gadgetPeers(db: Database, gadget: GadgetRow): Promise<GadgetPeer[]> {
  const speaker = await speakerFor(db, gadget.orgId, gadget.userId);
  const rows = await db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, gadget.orgId), isNull(agents.archivedAt)));
  const lodi = await lodiFor(db, gadget.orgId, gadget.userId);
  return rows
    .filter((a) => (isRightHand(a) ? a.id === lodi?.id : canTalkTo(a, gadget.userId, speaker)))
    .map((a) => ({
      agentId: a.id,
      name: a.name,
      appearance: lookOf(a) ?? (isRightHand(a) ? (RIGHT_HAND_DEFAULTS.appearance as AgentAppearance) : DEFAULT_LOOK),
      rightHand: isRightHand(a),
    }))
    .sort((x, y) => Number(y.rightHand) - Number(x.rightHand) || x.name.localeCompare(y.name));
}

const DEFAULT_LOOK: AgentAppearance = { color: "sky", eyes: "round", accessory: "none" };

/** The person's DM with one of the gadget's agents (checked against `gadgetPeers`), opened when needed. */
export async function gadgetChannel(db: Database, gadget: GadgetRow, agentId: string) {
  const peer = (await gadgetPeers(db, gadget)).find((p) => p.agentId === agentId);
  if (!peer) throw new NotFoundError("This agent can't talk to you from the gadget", "gadget.agent_unavailable");
  const dm = await openPersonAgentDm(db, gadget.orgId, gadget.userId, agentId);
  return { peer, channelId: dm.id };
}

/** A firmware on offer for a Charm newer than the one it runs (null: nothing newer), as the server's source says. */
export type GadgetOfferOf = (
  board: string,
  running: string,
) => Promise<{ version: string; notes: string; important: boolean } | null>;

/**
 * Tells each Charm's person in the app that a newer firmware is on offer for it (ADR 0294): one inbox row per Charm and
 * version (`gadget_update:<gadgetId>:<version>`, so a restart or another replica says nothing twice), the row of an
 * older version closed. Inbox only: the Charm shows it on its own screen too, and installing stays the person's.
 */
export async function notifyGadgetUpdates(deps: NotificationDeps, offerOf: GadgetOfferOf): Promise<number> {
  const rows = await deps.db
    .select({
      id: schema.gadgets.id,
      orgId: schema.gadgets.orgId,
      userId: schema.gadgets.userId,
      name: schema.gadgets.name,
      firmware: schema.gadgets.firmware,
      board: schema.gadgets.board,
    })
    .from(schema.gadgets)
    .where(and(isNull(schema.gadgets.deletedAt), isNotNull(schema.gadgets.tokenHash)));
  let told = 0;
  for (const g of rows) {
    const offer = await offerOf(gadgetBoard(g), g.firmware).catch(() => null);
    if (!offer) continue;
    const groupKey = `gadget_update:${g.id}:${offer.version}`;
    const [said] = await deps.db
      .select({ id: schema.notifications.id })
      .from(schema.notifications)
      .where(and(eq(schema.notifications.orgId, g.orgId), eq(schema.notifications.groupKey, groupKey)))
      .limit(1);
    if (said) continue;
    await resolveNotifications(deps, g.orgId, {
      groupKeyPrefix: `gadget_update:${g.id}:`,
      userIds: [g.userId],
    }).catch(() => 0);
    const made = await notify(deps, {
      orgId: g.orgId,
      userIds: [g.userId],
      kind: "gadget_update",
      groupKey,
      source: { gadgetId: g.id, label: g.name },
      latest: {
        title: offer.version,
        ...(offer.notes ? { text: offer.notes.slice(0, 280) } : {}),
        ...(offer.important ? { reason: "important" } : {}),
      },
    });
    told += made.length;
  }
  return told;
}

/** The Charm runs the version on offer, or nothing newer is: its update notice is done. */
export async function settleGadgetUpdate(deps: NotificationDeps, gadget: { id: string; orgId: string }) {
  await resolveNotifications(deps, gadget.orgId, { groupKeyPrefix: `gadget_update:${gadget.id}:` });
}
