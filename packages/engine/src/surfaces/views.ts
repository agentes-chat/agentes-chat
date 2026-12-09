import { and, asc, type Database, type Executor, eq, gt, inArray, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { agentsByHandle } from "../agents";
import { randomToken, sha256 } from "../crypto";
import { requireDesktopAccess } from "../desktop";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { getIssue } from "../issues";
import { publicPageLink } from "../message-links";
import { can, getMembership, requireActiveMembership, requirePermission } from "../organizations";
import { personLocale } from "../requester";
import { isRightHand } from "../right-hand";
import type { SecretRequestView } from "../secrets";
import { billingHold } from "../standing";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { VAULT_LIMITS, type VaultScope } from "../vault/service";
import { SEND_VIEW_LINK_TOOL, surfaceAllowed, surfaceOn } from "./config";
import { surfaceReaderOfRun } from "./deliveries";

/**
 * Pages of ours that open from a link in the outside chat, each built for one view (ADR 0187 §12): an agent's live
 * screen, the board of tasks, one task, the workspace's way to a plan while it waits for one, and a field to type a
 * secret in. The right hand asks for the screen, the board, a task and a secret for the Vault with `send_view_link` on
 * a turn that came from the surface; the plan view is minted by core alone, on a billing hold (`planViewLinks`), and
 * a secret view for an agent's request by its card's delivery (`secretViewLinks`). A link is minted when the reply's
 * delivery is listed, for the linked person alone, and its token is the proof: no sign-in. The page trades the token
 * for a session it keeps in its tab, and every request of that session checks again the link, the membership and what
 * the person may see. A link to something that only shows (a board, a task) opens again until it ends; any other kind
 * (a screen, whose page can take control, a plan, which moves money, and a secret, which takes one) opens once, within
 * minutes (`VIEW_LINK_MS`).
 *
 * ponytail: the link, its opened mark and the session are rows of `verifications`, like link codes. A table of their
 * own when views need listing, or closing from somewhere else.
 */

const { verifications, surfaceLinks, surfaceDeliveries, users, agents, agentRunSteps, secretRequests } = schema;

export const SURFACE_VIEW_KINDS = ["screen", "board", "task", "plan", "secret"] as const;
export type SurfaceViewKind = (typeof SURFACE_VIEW_KINDS)[number];
/** The views the right hand may ask for. Never `plan`: only a billing hold makes one. */
const ASKED_VIEW_KINDS = ["screen", "board", "task", "secret"] as const satisfies readonly SurfaceViewKind[];

const HOUR_MS = 60 * 60_000;
/**
 * The kinds whose link opens again and again, as long as each lasts from when it is sent, and its pages with it. A
 * kind not here opens once, within `VIEW_FIRST_OPEN_MS`, and its page then stays `VIEW_OPEN_MS`: so must any kind that
 * moves money (a plan), reveals or takes a secret, decides an approval, connects an account or takes control of a
 * computer (a screen), since a chat keeps a sent button forever and a forwarded one opens for whoever has it.
 */
export const VIEW_LINK_MS: Partial<Record<SurfaceViewKind, number>> = {
  board: 48 * HOUR_MS,
  task: 48 * HOUR_MS,
};
/** How long a link of a kind that opens once waits for that open. */
export const VIEW_FIRST_OPEN_MS = 10 * 60_000;
/** How long the page of a link that opens once stays usable. */
export const VIEW_OPEN_MS = 30 * 60_000;
/** A secret's page, which only takes one value, stays usable this long instead. */
export const SECRET_VIEW_OPEN_MS = 10 * 60_000;
/** Taking control on a screen's page closes it this long after, at the latest. */
export const VIEW_CONTROL_MS = 15 * 60_000;
/** Links one reply carries at most. */
export const VIEWS_PER_REPLY = 3;

const linkId = (token: string) => `surface-view:${sha256(token)}`;
const openedId = (token: string) => `surface-view-opened:${sha256(token)}`;
const sessionId = (secret: string) => `surface-view-session:${sha256(secret)}`;

/** What a link opens, for whom: kept on the tool's step, on the link and on the session. */
interface ViewGrant {
  kind: SurfaceViewKind;
  /** The agent whose screen it is, the task, or the workspace for its board or its plan. */
  targetId: string;
  userId: string;
  linkId: string;
  orgId: string;
  /** A screen's session after "Take control". */
  control?: true;
  /** A secret view for the Vault: what is saved, never its value. Absent on one that answers an agent's request. */
  draft?: SecretDraft;
}

/** What a secret view saves in the Vault, checked when the right hand asked for it. Never a value. */
export interface SecretDraft {
  kind: "login" | "key";
  title: string;
  /** A login's site (https origin) and the username to keep with it. */
  website: string | null;
  username: string | null;
  /** A key's variable name. */
  keyName: string | null;
  scope: VaultScope;
  /** The agents that may use it. */
  agentIds: string[];
}

export interface SurfaceViewSession extends ViewGrant {
  expiresAt: Date;
  /** What the page's bar names: the agent, or the task. */
  subject: ViewSubject;
}

type ViewSubject =
  | { kind: "screen"; agentId: string; name: string }
  | { kind: "board" }
  | { kind: "task"; number: number; title: string }
  | { kind: "plan"; orgName: string }
  /** `requestId`: the agent's request it answers; null for one that saves to the Vault. */
  | { kind: "secret"; title: string; requestId: string | null };

export const viewGone = () => new NotFoundError("This link ran out. Ask for a new one in the chat.", "view.gone");

const grantOf = (stored: unknown): ViewGrant | null => {
  const v = (stored ?? {}) as Partial<ViewGrant>;
  const known = SURFACE_VIEW_KINDS.includes(v.kind as SurfaceViewKind);
  return known && v.targetId && v.userId && v.linkId && v.orgId ? (v as ViewGrant) : null;
};

/** A row's value as the grant it holds. */
const storedGrant = (value: string | undefined): ViewGrant | null => {
  try {
    return value ? grantOf(JSON.parse(value)) : null;
  } catch {
    return null;
  }
};

/**
 * What the person may see of a view's object now, by the app's own rule for it: the agent's screen
 * (`requireDesktopAccess`), the task (`getIssue`), the board (a member), the plan (`manage_billing`, as the billing
 * link's own rule). Throws what the app's route would.
 */
async function subjectOf(
  db: Database,
  grant: Pick<ViewGrant, "kind" | "targetId" | "userId" | "orgId" | "draft">,
): Promise<ViewSubject> {
  if (grant.kind === "board") return { kind: "board" };
  if (grant.kind === "secret") return secretSubject(db, grant);
  if (grant.kind === "plan") {
    const membership = await requirePermission(db, grant.userId, grant.orgId, "manage_billing");
    return { kind: "plan", orgName: membership.orgName };
  }
  if (grant.kind === "task") {
    const task = await getIssue(db, { type: "person", userId: grant.userId }, grant.orgId, { id: grant.targetId });
    return { kind: "task", number: task.number, title: task.title };
  }
  await requireDesktopAccess(db, grant.userId, grant.orgId, grant.targetId);
  const [agent] = await db
    .select({ name: agents.name })
    .from(agents)
    .where(and(eq(agents.orgId, grant.orgId), eq(agents.id, grant.targetId)));
  if (!agent) throw new NotFoundError();
  return { kind: "screen", agentId: grant.targetId, name: agent.name };
}

/**
 * A secret view's subject: for the Vault, a team item still takes `manage_credentials`; for an agent's request, it is
 * still this person's and still waits for an answer.
 */
async function secretSubject(
  db: Database,
  grant: Pick<ViewGrant, "targetId" | "userId" | "orgId" | "draft">,
): Promise<ViewSubject> {
  const { draft } = grant;
  if (draft) {
    if (
      draft.scope === "team" &&
      !can(await requireActiveMembership(db, grant.userId, grant.orgId), "manage_credentials")
    )
      throw new ForbiddenError();
    return { kind: "secret", title: draft.title, requestId: null };
  }
  // Imported on use, as the Vault's code is: the request's module reaches the agents' computers.
  const { secretLabelOf, secretRequestView } = await import("../secrets");
  const [row] = await db
    .select()
    .from(secretRequests)
    .where(and(eq(secretRequests.orgId, grant.orgId), eq(secretRequests.id, grant.targetId)));
  if (!row || row.requestedForUserId !== grant.userId || secretRequestView(row).status !== "pending")
    throw new NotFoundError();
  return { kind: "secret", title: secretLabelOf(row), requestId: row.id };
}

/**
 * Whether the grant still stands: the surface is on, the link it was made for is the person's and active, their
 * account may use the surface, they are a member in good standing, and they may see what it shows. The subject, or
 * null.
 */
async function standing(db: Database, grant: ViewGrant): Promise<ViewSubject | null> {
  const surface = surfaceOn();
  if (!surface) return null;
  const [link] = await db
    .select({ email: users.email })
    .from(surfaceLinks)
    .innerJoin(users, eq(users.id, surfaceLinks.userId))
    .where(
      and(
        eq(surfaceLinks.id, grant.linkId),
        eq(surfaceLinks.userId, grant.userId),
        eq(surfaceLinks.surface, surface.id),
        eq(surfaceLinks.status, "active"),
      ),
    );
  if (!link || !surfaceAllowed(link.email)) return null;
  try {
    await requireActiveMembership(db, grant.userId, grant.orgId);
    return await subjectOf(db, grant);
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ForbiddenError) return null;
    throw error;
  }
}

/** The view's name in the person's language, as its link's button and the page's bar say it. */
export function viewTitle(locale: AppLocale, subject: ViewSubject): string {
  if (subject.kind === "screen") return serverText(locale, "surface.view.title.screen", { name: subject.name });
  if (subject.kind === "task") return `#${subject.number} ${subject.title}`;
  if (subject.kind === "plan") return serverText(locale, "surface.view.title.plan", { org: subject.orgName });
  if (subject.kind === "secret") return serverText(locale, "surface.view.title.secret", { title: subject.title });
  return serverText(locale, "surface.view.title.board");
}

// ── Asked for by the right hand ───────────────────────────────────────────────

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

async function requestView(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> {
  const surface = surfaceOn();
  const refused = (content: string): ToolOutput => ({ content, isError: true });
  const reader = surface ? await surfaceReaderOfRun(ctx.db, ctx.orgId, ctx.runId, ctx.channelId) : null;
  if (!surface || !reader) {
    return refused(
      "Nobody reads this conversation on an outside chat right now, so no link is sent. In the app the person opens the screen, the board or the task themselves: say where it is.",
    );
  }
  const kind = input.view as (typeof ASKED_VIEW_KINDS)[number];
  if (!ASKED_VIEW_KINDS.includes(kind)) return refused(`Pick a view: ${ASKED_VIEW_KINDS.join(", ")}.`);
  let targetId = ctx.orgId;
  if (kind === "secret") return requestSecretView(input, ctx, { surface, reader, refused });
  if (kind === "screen") {
    const named = await agentsByHandle(ctx.db, ctx.orgId, [input.agent]);
    const agent = named.rows[0];
    if (!agent) return refused("Say whose screen in `agent`: the @handle of an agent of this workspace.");
    targetId = agent.id;
  }
  if (kind === "task") {
    const number = Number(input.task);
    if (!Number.isInteger(number) || number < 1) return refused("Say which task in `task`: its number.");
    const person = { type: "person" as const, userId: reader.userId };
    const task = await getIssue(ctx.db, person, ctx.orgId, { number }).catch(() => null);
    if (!task) return refused(`They see no task #${number}.`);
    targetId = task.id;
  }
  const grant: ViewGrant = { kind, targetId, orgId: ctx.orgId, ...reader };
  const subject = await standing(ctx.db, grant);
  if (!subject) {
    return refused(
      kind === "screen"
        ? "They may not watch this agent's whole screen, or it has none to show (a browser alone shows in the agentes.chat app). Say so in one line."
        : "They can't open this from there right now. Say so in one line.",
    );
  }
  const reuse = VIEW_LINK_MS[kind];
  const lasts = reuse
    ? `It opens as often as they like for ${reuse / HOUR_MS} hours.`
    : `It opens once, within ${VIEW_FIRST_OPEN_MS / 60_000} minutes, and the page then stays open ${VIEW_OPEN_MS / 60_000} minutes.`;
  return {
    content: `A link to ${viewTitle("en", subject)} goes with your reply on ${surface.name}, as a button that opens the page as them for whoever has it, so they should keep it to themselves. ${lasts} Say in one line what it opens and how long it works. Never write a link yourself.`,
    data: { surfaceView: grant },
  };
}

/**
 * A secret view for the Vault: what the person types there is saved as the login or key `input.secret` describes,
 * checked here by the Vault's own rules, so the page only takes a value. A team item falls back to a personal one for
 * someone who can't manage credentials.
 */
async function requestSecretView(
  input: Record<string, unknown>,
  ctx: ToolContext,
  {
    surface,
    reader,
    refused,
  }: {
    surface: { name: string };
    reader: { userId: string; linkId: string };
    refused: (content: string) => ToolOutput;
  },
): Promise<ToolOutput> {
  const asked = (input.secret ?? {}) as Record<string, unknown>;
  const { cleanKeyName, cleanKind, cleanScope, cleanText, cleanWebsite } = await import("../vault/items");
  let draft: SecretDraft;
  let personalOnly = false;
  try {
    const kind = cleanKind(asked.kind);
    if (kind === "contact") return refused("A contact is saved with vault_save: this page is for a password or a key.");
    const website = kind === "login" ? cleanWebsite(str(asked.website)) : null;
    const keyName = kind === "key" ? cleanKeyName(str(asked.keyName)) : null;
    const username =
      kind === "login" ? cleanText(str(asked.username), VAULT_LIMITS.username, "username") || null : null;
    const title =
      cleanText(str(asked.title), VAULT_LIMITS.title, "title") || (website ? new URL(website).host : (keyName ?? ""));
    let scope = cleanScope(asked.scope ?? "personal");
    const membership = await getMembership(ctx.db, reader.userId, ctx.orgId);
    if (scope === "team" && !(membership && can(membership, "manage_credentials"))) {
      scope = "personal";
      personalOnly = true;
    }
    const handles = Array.isArray(asked.agents) ? asked.agents : [];
    const named = await agentsByHandle(ctx.db, ctx.orgId, handles);
    if (named.missing.length > 0)
      return refused(`No agent here goes by ${named.missing.map((h) => `@${h}`).join(", ")}.`);
    const agentIds = handles.length > 0 ? named.rows.map((r) => r.id) : [ctx.agentId];
    draft = { kind, title, website, username, keyName, scope, agentIds };
  } catch (error) {
    if (error instanceof ValidationError) return refused(`${error.message}. Fix it and call again.`);
    throw error;
  }
  const grant: ViewGrant = { kind: "secret", targetId: ctx.orgId, orgId: ctx.orgId, ...reader, draft };
  if (!(await standing(ctx.db, grant)))
    return refused("They can't open this from there right now. Say so in one line.");
  const fallback = personalOnly
    ? " They can't manage the team's credentials, so it is saved as theirs alone: say so in a few words."
    : "";
  return {
    content: `A button to type ${draft.title} goes with your reply on ${surface.name}. It opens a page for them alone, once, for ${SECRET_VIEW_OPEN_MS / 60_000} minutes. The value goes straight into the Vault and never reaches you or this chat. A line here says when it is saved.${fallback} Say in one line what to tap, and never ask for the value in the chat.`,
    data: { surfaceView: grant },
  };
}

/**
 * `send_view_link`, the right hand's alone and only where a surface is on: it asks for a link to one page of ours to
 * go out with its reply. Nothing is minted here and the model never reads a link, so none can end up in its words.
 */
export function createSurfaceViewToolSource(): ToolSource {
  const tool: ToolDefinition = {
    name: SEND_VIEW_LINK_TOOL,
    description:
      "Send the person a link that opens one page of ours inside the outside chat they are reading you on, with no sign-in: an agent's live screen (where they may also take control of it), the board of the workspace's tasks, or one task. Use it when they ask to see, watch or open any of these, or to take control of an agent's computer. With view secret it opens a field where they type a password or key that goes straight into the Vault, never through the chat: use it whenever they want to save one, or a task needs one. The link goes with your next reply as a button, opens as them for whoever has it, and stops by itself: a board or a task after 2 days, a screen or a secret after one open within 10 minutes. Only for a conversation they read on the outside chat: in the app it sends nothing.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        view: {
          type: "string",
          enum: [...ASKED_VIEW_KINDS],
          description:
            "screen: an agent's live screen, with Take control on it. board: the workspace's tasks. task: one task. secret: a field to type a password or key into the Vault.",
        },
        agent: { type: "string", minLength: 1, maxLength: 64, description: "With `screen`: the agent's @handle." },
        task: { type: "integer", minimum: 1, description: "With `task`: the task's number." },
        secret: {
          type: "object",
          description: "With `secret`: what is saved. Never the value: they type it on the page.",
          properties: {
            kind: {
              type: "string",
              enum: ["login", "key"],
              description: "login: a site's password. key: an API key or token.",
            },
            title: {
              type: "string",
              maxLength: VAULT_LIMITS.title,
              description: "Its name in the Vault. Default: the site, or the key's name.",
            },
            website: { type: "string", maxLength: VAULT_LIMITS.website, description: "A login's site, https." },
            username: {
              type: "string",
              maxLength: VAULT_LIMITS.username,
              description: "A login's username, when known.",
            },
            keyName: {
              type: "string",
              maxLength: 64,
              description: "A key's variable name, capitals, digits and _ (like GITHUB_TOKEN).",
            },
            scope: {
              type: "string",
              enum: ["personal", "team"],
              description: "personal (default): theirs alone. team: the workspace's.",
            },
            agents: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 64 },
              maxItems: 20,
              description: "@handles of the agents that may use it. Default: you.",
            },
          },
          required: ["kind"],
          additionalProperties: false,
        },
      },
      required: ["view"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Send a link to a page (${str(input.view)})` }),
    execute: requestView,
  };
  return {
    name: "surface-views",
    async tools(ctx) {
      if (!ctx.runId || !surfaceOn()) return [];
      const [agent] = await ctx.db
        .select({ builtin: agents.builtin })
        .from(agents)
        .where(and(eq(agents.orgId, ctx.orgId), eq(agents.id, ctx.agentId)));
      return isRightHand(agent) ? [tool] : [];
    },
  };
}

// ── Minted as the delivery is listed ──────────────────────────────────────────

/**
 * The views the run asked for before it posted this message and after its last one that went out on the surface,
 * oldest first. A line the surface never got (work in progress, a quiet notice) takes no link with it.
 */
async function askedBefore(
  db: Executor,
  orgId: string,
  message: { id: string; agentRunId: string | null },
): Promise<ViewGrant[]> {
  if (!message.agentRunId) return [];
  const posted = sql`(select s.seq from ${agentRunSteps} s where s.run_id = ${message.agentRunId} and s.kind = 'message' and s.data->>'messageId' = ${message.id} limit 1)`;
  const rows = await db
    .select({ data: agentRunSteps.data })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, orgId),
        eq(agentRunSteps.runId, message.agentRunId),
        eq(agentRunSteps.kind, "tool_result"),
        sql`${agentRunSteps.data}->>'name' = ${SEND_VIEW_LINK_TOOL}`,
        sql`${agentRunSteps.data}->'data' ? 'surfaceView'`,
        sql`${agentRunSteps.seq} < ${posted}`,
        sql`${agentRunSteps.seq} > coalesce((select max(p.seq) from ${agentRunSteps} p where p.run_id = ${message.agentRunId} and p.kind = 'message' and p.seq < ${posted} and exists (select 1 from ${surfaceDeliveries} d where d.kind = 'reply' and d.message_id = (p.data->>'messageId')::uuid)), -1)`,
      ),
    )
    .orderBy(asc(agentRunSteps.seq));
  return rows.flatMap((r) => {
    const grant = grantOf((r.data.data as { surfaceView?: unknown } | undefined)?.surfaceView);
    return grant ? [grant] : [];
  });
}

export interface SurfaceViewLink {
  kind: SurfaceViewKind;
  title: string;
  url: string;
}

/**
 * The links a reply's delivery carries, minted now: one per view its run asked for, for the link the delivery goes
 * out on and that person alone, while they may still see it. Each listing mints new ones, so a link's time starts as
 * the service gets it. The token is shown here once and kept only hashed.
 */
export async function viewLinksOf(
  db: Database,
  orgId: string,
  message: { id: string; agentRunId: string | null },
  link: { id: string; userId: string },
  locale: AppLocale,
  /** `secrets`: the service shows a secret view (an older one can't read its kind). */
  options: { secrets?: boolean } = {},
): Promise<SurfaceViewLink[]> {
  const asked = (await askedBefore(db, orgId, message)).filter(
    (g) =>
      g.linkId === link.id &&
      g.userId === link.userId &&
      g.orgId === orgId &&
      (g.kind !== "secret" || options.secrets === true),
  );
  const what = (g: ViewGrant) => `${g.kind}:${g.targetId}:${g.draft?.keyName ?? g.draft?.website ?? ""}`;
  const unique = asked.filter((g, i) => asked.findIndex((o) => what(o) === what(g)) === i);
  const out: SurfaceViewLink[] = [];
  for (const { control: _, ...grant } of unique.slice(0, VIEWS_PER_REPLY)) {
    const subject = await standing(db, grant);
    if (subject) out.push(await mint(db, grant, viewTitle(locale, subject)));
  }
  return out;
}

/** A link's token, kept hashed, and the link that shows it once. */
async function mint(db: Database, grant: ViewGrant, title: string): Promise<SurfaceViewLink> {
  const token = randomToken(32);
  await db.insert(verifications).values({
    id: Bun.randomUUIDv7(),
    identifier: linkId(token),
    value: JSON.stringify(grant),
    expiresAt: new Date(Date.now() + (VIEW_LINK_MS[grant.kind] ?? VIEW_FIRST_OPEN_MS)),
  });
  // After the `#`: a browser sends no fragment to a server, so the token stays out of every request and log.
  return { kind: grant.kind, title, url: publicPageLink(`/v#t=${token}`) };
}

/**
 * The plan view for the linked person, minted now: one link while the workspace waits on a billing hold and they may
 * pay for it (`manage_billing`), none otherwise. Only the billing service writes a billing hold, so a server with no
 * billing service never mints one.
 */
export async function planViewLinks(
  db: Database,
  orgId: string,
  link: { id: string; userId: string },
  locale: AppLocale,
): Promise<SurfaceViewLink[]> {
  if ((await billingHold(db, orgId)) === null) return [];
  const grant: ViewGrant = { kind: "plan", targetId: orgId, userId: link.userId, linkId: link.id, orgId };
  const subject = await standing(db, grant);
  return subject ? [await mint(db, grant, viewTitle(locale, subject))] : [];
}

/**
 * The secret view for an agent's request, minted now: one link while the request still waits on the linked person,
 * none otherwise. The page seals the value to the agent's computer, as the app's card does.
 */
export async function secretViewLinks(
  db: Database,
  orgId: string,
  link: { id: string; userId: string },
  requestId: string,
  locale: AppLocale,
): Promise<SurfaceViewLink[]> {
  const grant: ViewGrant = { kind: "secret", targetId: requestId, userId: link.userId, linkId: link.id, orgId };
  const subject = await standing(db, grant);
  return subject ? [await mint(db, grant, viewTitle(locale, subject))] : [];
}

// ── Opened by the page ────────────────────────────────────────────────────────

export interface SurfaceViewInfo {
  kind: SurfaceViewKind;
  /** A screen's page whose person took control on it. */
  control: boolean;
  orgId: string;
  orgName: string;
  title: string;
  /** The agent whose screen it shows, and its name for the page's words. */
  agentId: string | null;
  agentName: string | null;
  /** The task it shows. */
  taskId: string | null;
  /** When the page closes. */
  expiresAt: string;
  /** The same, as milliseconds from this answer: a phone's own clock may be wrong. */
  closesInMs: number;
  /** The person's language: the page is written in it. */
  locale: AppLocale;
  /** The outside chat's name, for "ask for a new one in …". */
  surface: string;
}

async function infoOf(db: Database, session: SurfaceViewSession): Promise<SurfaceViewInfo> {
  const [membership, locale] = await Promise.all([
    getMembership(db, session.userId, session.orgId),
    personLocale(db, session.userId),
  ]);
  return {
    kind: session.kind,
    control: session.control === true,
    orgId: session.orgId,
    orgName: membership?.orgName ?? "",
    title: viewTitle(locale, session.subject),
    agentId: session.kind === "screen" ? session.targetId : null,
    agentName: session.subject.kind === "screen" ? session.subject.name : null,
    taskId: session.kind === "task" ? session.targetId : null,
    expiresAt: session.expiresAt.toISOString(),
    closesInMs: Math.max(0, session.expiresAt.getTime() - Date.now()),
    locale,
    surface: surfaceOn()?.name ?? "",
  };
}

/**
 * The page trades its link's token for a session: the secret it then sends with every request, kept only hashed. A
 * link of a `VIEW_LINK_MS` kind trades again until it ends, each session ending with it. Any other link trades once:
 * `view.opened` after (while its page could still be open). `view.gone` for one that ran out, never existed, or whose
 * person lost what it shows.
 */
export async function openSurfaceView(
  db: Database,
  token: string,
): Promise<{ session: string; view: SurfaceViewInfo }> {
  const at = new Date();
  const secret = randomToken(32);
  const live = and(eq(verifications.identifier, linkId(token)), gt(verifications.expiresAt, at));
  const opened = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ value: verifications.value, expiresAt: verifications.expiresAt })
      .from(verifications)
      .where(live);
    const grant = storedGrant(row?.value);
    if (!row || !grant) return null;
    const session = { id: Bun.randomUUIDv7(), identifier: sessionId(secret), value: JSON.stringify(grant) };
    if (VIEW_LINK_MS[grant.kind]) {
      await tx.insert(verifications).values({ ...session, expiresAt: row.expiresAt });
      return { grant, expiresAt: row.expiresAt };
    }
    // Spent by whichever open deletes it first.
    const [spent] = await tx.delete(verifications).where(live).returning({ id: verifications.id });
    if (!spent) return null;
    const expiresAt = new Date(at.getTime() + (grant.kind === "secret" ? SECRET_VIEW_OPEN_MS : VIEW_OPEN_MS));
    await tx.insert(verifications).values([
      { id: Bun.randomUUIDv7(), identifier: openedId(token), value: "1", expiresAt },
      { ...session, expiresAt },
    ]);
    return { grant, expiresAt };
  });
  if (!opened) {
    const [before] = await db
      .select({ id: verifications.id })
      .from(verifications)
      .where(and(eq(verifications.identifier, openedId(token)), gt(verifications.expiresAt, at)));
    if (before) {
      throw new ConflictError("This link was already opened. Ask for a new one in the chat.", "view.opened");
    }
    throw viewGone();
  }
  const subject = await standing(db, opened.grant);
  if (!subject) {
    await db.delete(verifications).where(eq(verifications.identifier, sessionId(secret)));
    throw viewGone();
  }
  return { session: secret, view: await infoOf(db, { ...opened.grant, expiresAt: opened.expiresAt, subject }) };
}

/**
 * The session behind a page's secret, checked whole on every use (`standing`): `view.gone` once its time is up, its
 * link or membership ended, or the person may no longer see what it shows.
 */
export async function surfaceViewSession(db: Database, secret: string): Promise<SurfaceViewSession> {
  const [row] = await db
    .select({ value: verifications.value, expiresAt: verifications.expiresAt })
    .from(verifications)
    .where(and(eq(verifications.identifier, sessionId(secret)), gt(verifications.expiresAt, new Date())));
  const grant = storedGrant(row?.value);
  const subject = grant ? await standing(db, grant) : null;
  if (!row || !grant || !subject) throw viewGone();
  return { ...grant, expiresAt: row.expiresAt, subject };
}

/** What the page shows around its view. */
export const surfaceViewInfo = async (db: Database, secret: string) => infoOf(db, await surfaceViewSession(db, secret));

/**
 * The person took control on a screen's page: the session is a control one from now, and closes `VIEW_CONTROL_MS`
 * from now at the latest, never later than it would have.
 */
export async function markViewControl(db: Database, secret: string): Promise<SurfaceViewInfo> {
  const session = await surfaceViewSession(db, secret);
  if (session.kind !== "screen") throw new ForbiddenError("This page shows no screen", "view.not_allowed");
  const { expiresAt: was, subject, ...grant } = session;
  const expiresAt = new Date(Math.min(was.getTime(), Date.now() + VIEW_CONTROL_MS));
  await db
    .update(verifications)
    .set({ value: JSON.stringify({ ...grant, control: true }), expiresAt })
    .where(eq(verifications.identifier, sessionId(secret)));
  return infoOf(db, { ...grant, control: true, expiresAt, subject });
}

/** What a plan view's page shows: whose plan, whether the workspace still waits for one, and the way back to the chat. */
export interface SurfaceViewPlan {
  orgName: string;
  /** Still on a billing hold: the page offers the plan, or, back from paying, waits for the hold to lift. */
  held: boolean;
  surface: string;
  /** Opens the outside chat with nothing typed. */
  backUrl: string;
}

export async function viewPlan(db: Database, session: SurfaceViewSession): Promise<SurfaceViewPlan> {
  if (session.subject.kind !== "plan") throw new ForbiddenError("This page shows no plan", "view.not_allowed");
  const surface = surfaceOn();
  return {
    orgName: session.subject.orgName,
    held: (await billingHold(db, session.orgId)) !== null,
    surface: surface?.name ?? "",
    backUrl: surface?.openUrl.replace("{text}", "") ?? "",
  };
}

/** What a secret view's page shows: what is saved (or the agent's request it answers), and the way back to the chat. */
export interface SurfaceViewSecret {
  /** Saving to the Vault: what, where it is kept and who may use it. Null on a page that answers a request. */
  draft:
    | (Omit<SecretDraft, "agentIds"> & {
        /** The person may keep it as the team's (`manage_credentials`). */
        canTeam: boolean;
        /** The agents that may use it, by name. */
        agents: string[];
        /**
         * Per scope the page may pick: saving there replaces a value already in the Vault (the same key name, or the
         * same login with the draft's username), whose access stays as it is.
         */
        replaces: Record<"personal" | "team", boolean>;
      })
    | null;
  /** The agent's request the page answers. */
  request: SecretRequestView | null;
  /** The agent that asked, by name. */
  agent: string | null;
  surface: string;
  /** Opens the outside chat with nothing typed. */
  backUrl: string;
}

export async function viewSecretPage(db: Database, session: SurfaceViewSession): Promise<SurfaceViewSecret> {
  if (session.subject.kind !== "secret") throw new ForbiddenError("This page takes no secret", "view.not_allowed");
  const surface = surfaceOn();
  const back = { surface: surface?.name ?? "", backUrl: surface?.openUrl.replace("{text}", "") ?? "" };
  const namesOf = async (ids: string[]) =>
    ids.length === 0
      ? []
      : (
          await db
            .select({ id: agents.id, name: agents.name })
            .from(agents)
            .where(and(eq(agents.orgId, session.orgId), inArray(agents.id, ids)))
        )
          .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
          .map((a) => a.name);
  const { draft } = session;
  if (draft) {
    const membership = await getMembership(db, session.userId, session.orgId);
    const { draftItem } = await import("./secret-view");
    const { agentIds, ...rest } = draft;
    const canTeam = Boolean(membership && can(membership, "manage_credentials"));
    const saved = (ownerUserId: string | null) =>
      draftItem(db, session.orgId, ownerUserId, draft, draft.username).then(Boolean);
    return {
      draft: {
        ...rest,
        canTeam,
        agents: await namesOf(agentIds),
        replaces: { personal: await saved(session.userId), team: canTeam && (await saved(null)) },
      },
      request: null,
      agent: null,
      ...back,
    };
  }
  const { secretRequestView } = await import("../secrets");
  const [row] = await db
    .select()
    .from(secretRequests)
    .where(and(eq(secretRequests.orgId, session.orgId), eq(secretRequests.id, session.targetId)));
  if (!row) throw viewGone();
  const [agent] = await namesOf([row.agentId]);
  return { draft: null, request: secretRequestView(row), agent: agent ?? null, ...back };
}

/**
 * Ends a page's session: a secret view's page takes one answer. False when it had already ended, so a write made under
 * the same transaction can be the only one: a second answer waits on this row, then finds it gone.
 */
export async function endSurfaceView(db: Executor, secret: string): Promise<boolean> {
  const ended = await db
    .delete(verifications)
    .where(and(eq(verifications.identifier, sessionId(secret)), gt(verifications.expiresAt, new Date())))
    .returning({ id: verifications.id });
  return ended.length > 0;
}
