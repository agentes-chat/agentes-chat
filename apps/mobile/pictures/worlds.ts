import {
  type ApiClient,
  ApiError,
  type Approval,
  type CodeSession,
  type DriveFolder,
  type MachineAccount,
  type VaultItem,
  type VaultItemDetail,
  type VaultOverview,
} from "@agenteschat/client";
import { renameSheet, SYSTEM, setValues, sheetIds, sheetLocale, writeDocument } from "@agenteschat/live";
import { type ExampleWords, exampleWidgetSpec } from "@agenteschat/ui/widgets/spec";
import { lineOf, lodiOffers, OPEN_PAGE_WHY, openPageOffer } from "../../web/stories/chat/open-page";
import { lodiViews, VIEW_TASK_TITLE, viewTask } from "../../web/stories/chat/view-chips";
import { codeSession, codeTerminals } from "../../web/test/code-session-fixture";
import {
  ADA_ID,
  ATLAS_ID,
  ENG_ID,
  type FakeState,
  fakeDashboardsOf,
  fakeLiveOf,
  fakeMachinesOf,
  GENERAL_ID,
  LODI_ID,
  meWithRole,
  NOW,
  ORG_ID,
  seedDm,
} from "../../web/test/fake-api";
import type { FakeSocket } from "../../web/test/fake-socket";
import { notification } from "../../web/test/fakes/notifications";

/**
 * A made-up workspace a shot opens in (`screens.ts`), on the web tests' fake server seeded in English, as the web's
 * screen stories have it (`apps/web/stories/app.tsx`). Names only from that seed (Acme, Walter, João, Ada, Atlas) and
 * addresses at example.com.
 */
export type World = {
  signedIn: boolean;
  /** The fake's own sample files, wiki pages, skills and routines; off: none. */
  samples?: boolean;
  /** Changes the seeded (English) state; its return value replaces it. */
  state?: (state: FakeState) => FakeState | undefined;
  /** Seeds the fake's parts that FakeState has no field for, by wrapping the api (synchronously). */
  prepare?: (api: ApiClient) => void;
  /** Frames pushed on the first socket once it is open (an agent at work: `agent.run`). */
  live?: (socket: FakeSocket) => void;
  /**
   * What the world adds through the fake's own api before any screen reads it, and fixed ids for what the fake names
   * as it seeds (`mockId`: a name that changes with the order screens first read things): each key stands for the id
   * it maps to, in what screens send and in what they are answered (`swapped`). Every call waits for it.
   */
  made?: (api: ApiClient) => Promise<Record<string, string | undefined>>;
  /** The forms that open a pushed picker are open (`forms.ts`): each picker's link shows its form's list. */
  forms?: true;
};

const plain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;

/** `value` with every string (and object key) `to` names exchanged for its value, in a copy: the fake's own stays. */
export function swapped<T>(value: T, to: ReadonlyMap<string, string>): T {
  if (to.size === 0) return value;
  if (typeof value === "string") return (to.get(value) ?? value) as T;
  if (Array.isArray(value)) return value.map((item) => swapped(item, to)) as T;
  if (!plain(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [to.get(k) ?? k, swapped(v, to)])) as T;
}

export const DESIGN_ID = "00000000-0000-4000-8000-0000000000c3";
export const DM_ADA_ID = `dm-${ADA_ID}`;
export const QUESTION_ID = "n-question";
export const REPORTS_FOLDER_ID = "folder-reports";
export const EMPTY_FOLDER_ID = "folder-empty";
/** Stands for the first sample file, whose id the fake makes up as it seeds. */
export const FIRST_FILE_ID = "file-first";
export const FAILED_SESSION_ID = "s-failed";
export const DM_LODI_ID = `dm-${LODI_ID}`;
/** The threads of #general where Lodi answered with an offer to open a screen, by what each one shows. */
export const OFFER_THREADS = {
  none: "t-none",
  roles: "t-roles",
  long: "t-long",
  agent: "t-agent",
  channel: "t-channel",
} as const;

const DAY = 24 * 3_600_000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

function team(state: FakeState) {
  state.channels.push({
    id: DESIGN_ID,
    name: "design",
    topic: "Screens, icons and copy",
    visibility: "public",
    isMember: true,
    createdAt: ago(9000),
  });
  state.channelMembers[DESIGN_ID] = [
    { type: "person", id: "u-walter" },
    { type: "person", id: "u-joao" },
  ];
  seedDm(state, { type: "agent", id: ADA_ID }, { ago: 12, unread: 1, body: "The weekly report is in the Drive." });
  const reply = (id: string, author: { type: "person" | "agent"; id: string }, body: string, minutes: number) => ({
    id,
    channelId: ENG_ID,
    threadId: "m-1",
    author,
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: ago(minutes),
  });
  state.messages.push(
    reply("m-1-r0", { type: "person", id: "u-walter" }, "Only on the phone, or on the web too?", 50),
    reply("m-1-r1", { type: "agent", id: ADA_ID }, "The fix is ready and reviewed: tokens compare in seconds now.", 32),
    reply("m-1-r2", { type: "person", id: "u-joao" }, "Can we ship it today?", 30),
  );
  state.notifications = [
    notification({
      id: QUESTION_ID,
      kind: "agent_question",
      waiting: true,
      actors: [{ type: "agent", id: ADA_ID }],
      source: { channelId: ENG_ID, threadId: "m-1", messageId: "m-2", questionId: "q-1" },
      latest: { title: "Ship the login fix today or wait for Monday?", text: "The fix is ready and reviewed." },
      createdAt: ago(4),
      updatedAt: ago(4),
    }),
    notification({
      id: "n-ap",
      kind: "approval",
      waiting: true,
      actors: [{ type: "agent", id: ATLAS_ID }],
      source: { approvalId: "ap-deploy", channelId: ENG_ID },
      latest: { title: "Run deploy workflow", text: "The 500 errors came back after release 2.14." },
      createdAt: ago(14),
      updatedAt: ago(14),
    }),
    notification({
      id: "n-thread",
      kind: "thread_reply",
      actors: [
        { type: "user", id: "u-joao" },
        { type: "agent", id: ADA_ID },
      ],
      count: 2,
      source: { channelId: ENG_ID, threadId: "m-1", label: "Login 401" },
      latest: { text: "Can we ship it today?" },
      createdAt: ago(30),
      updatedAt: ago(30),
    }),
  ];
  return state;
}

/**
 * Two folders with fixed ids, the first holding the first two sample files, and a fixed id for the first file (the fake
 * makes its files' ids up as it seeds them).
 */
function drive(api: ApiClient) {
  const files = api.artifacts;
  const list = files.list.bind(files);
  const real = files.folders.bind(files);
  const made = (id: string, name: string): DriveFolder => ({
    id,
    name,
    parentId: null,
    createdBy: { type: "person", id: "u-walter" },
    createdAt: ago(600),
    updatedAt: ago(600),
  });
  let placed: Promise<unknown> | null = null;
  const place = () =>
    (placed ??= list(ORG_ID).then((all) =>
      files.move(
        ORG_ID,
        all.slice(0, 2).map((f) => f.id),
        REPORTS_FOLDER_ID,
      ),
    ));
  files.folders = async (orgId) => {
    await place();
    return [...(await real(orgId)), made(REPORTS_FOLDER_ID, "Reports"), made(EMPTY_FOLDER_ID, "Archive")];
  };
  files.list = async (orgId, filters) => {
    await place();
    return list(orgId, filters);
  };
  const get = files.get.bind(files);
  files.get = async (orgId, id, version) =>
    get(orgId, id === FIRST_FILE_ID ? ((await list(orgId))[0]?.id ?? id) : id, version);
}

/**
 * A page of messages read with `onCards` hands over the approvals its messages' cards ask for, each as its own read
 * gives it, before the page returns: what the server answers to `include=cards`. Without them an approval card mounts
 * empty and grows after the conversation has placed itself at its end, which then rests short of it.
 */
export function pageCards(api: ApiClient) {
  const chat = api.chat;
  const messages = chat.messages.bind(chat);
  chat.messages = async (orgId, channelId, options = {}) => {
    const page = await messages(orgId, channelId, options);
    if (options.onCards) {
      const ids = new Set(page.flatMap((m) => (typeof m.meta?.approvalId === "string" ? [m.meta.approvalId] : [])));
      const read = await Promise.all([...ids].map((id) => api.approvals.get(orgId, id).catch(() => null)));
      const approvals = read.filter((a): a is Approval => a !== null);
      options.onCards({ artifacts: [], polls: [], choices: [], blocks: [], approvals });
    }
    return page;
  };
}

/**
 * Lodi's offers to open a screen: the one with a reason in its DM, each other in a thread of #general it answered.
 * Walter is a member there who may not change roles, so the roles offer reads who can't.
 */
function offers(state: FakeState) {
  team(state);
  lodiOffers(state, { page: "vault", why: OPEN_PAGE_WHY.vault });
  meWithRole(state, []);
  state.channelMembers[GENERAL_ID]?.push({ type: "agent", id: LODI_ID });
  const thread = (root: string, ask: string, params: Record<string, string>) => [
    lineOf(root, GENERAL_ID, { type: "person", id: "u-walter" }, `@lodi ${ask}`, 2, { mentionedAgentIds: [LODI_ID] }),
    openPageOffer(`${root}-offer`, GENERAL_ID, params, undefined, { threadId: root }),
  ];
  state.messages.push(
    ...thread(OFFER_THREADS.none, "where are the saved passwords?", { page: "vault" }),
    ...thread(OFFER_THREADS.roles, "can Reviewers merge now?", { page: "roles", why: OPEN_PAGE_WHY.roles }),
    ...thread(OFFER_THREADS.long, "can Ada and Atlas use Linear?", { page: "connectors", why: OPEN_PAGE_WHY.long }),
    ...thread(OFFER_THREADS.agent, "which repositories may Ada change?", {
      page: "agent",
      agentId: ADA_ID,
      why: OPEN_PAGE_WHY.agent,
    }),
    ...thread(OFFER_THREADS.channel, "can Ada answer here?", {
      page: "channel",
      channelId: GENERAL_ID,
      why: OPEN_PAGE_WHY.channel,
    }),
  );
  return state;
}

/** The team's api: the Drive's folders, and #eng's thread kept as the server keeps one a reply opened. */
function teamApi(api: ApiClient) {
  drive(api);
  void (
    api.threads as ApiClient["threads"] & { openByReply(o: string, t: string, at: string): Promise<void> }
  ).openByReply(ORG_ID, "m-1", ago(50));
}

/** Lodi's reply that sent the board, a task titled `title` and Ada's screen on the outside chat, in its DM. */
const views = (title: string): World => ({
  signedIn: true,
  state: (state) => lodiViews(team(state)),
  prepare: (api) => {
    teamApi(api);
    viewTask(api, title);
  },
});

/** Ids the work world fixes (`World.made`) for what the fake names as it seeds, by what each one is. */
export const FIXED = {
  skill: "skill-review",
  skillChange: "skill-review-change",
  routine: "routine-weekly",
  event: "event-standup",
  mission: "mission-app",
  wikiPage: "wiki-onboarding",
  file: "file-first",
} as const;
/** The work world's own: a group of agents, a board and its widget, a computer, an audit line, a join request. */
export const SECTOR_ID = "sector-eng";
export const BOARD_ID = "board-team";
export const EMPTY_BOARD_ID = "board-empty";
export const WIDGET_ID = "widget-revenue";
export const MACHINE_ID = "00000000-0000-4000-8000-000000000951";
export const AUDIT_ID = "audit-merge";
export const INVITATION_ID = "invitation-caio";
export const INVITE_LINK_ID = "link-1";
export const CONSULTATION_ID = "consult-deploy";
export const TEMPLATE_ID = "template-software";
export const PHONE_ID = "phone-pixel";
export const SESSION_ID = "session-refresh";
export const VAULT_ITEM_ID = "vault-login";
export const VAULT_CONNECTION_ID = "vault-1password";
export const ISSUE_NUMBER = 128;
export const WIKI_SLUG = "onboarding";
export const WIKI_FOLDER = "Processos";
/** An invitation of Walter's to Bento, signed out; any other token is one that no longer works. */
export const INVITE_TOKEN = "invite-acme-bento-0001";
/** The live world's files (`World.made`), by kind. */
export const LIVE = {
  document: "live-brief",
  spreadsheet: "live-budget",
  slides: "live-board-update",
  canvas: "live-sketch",
} as const;
/** The sign-in's flows past the email (`forms.ts`), by what the server answered for the address. */
export const SIGN_IN_FLOWS = {
  account: "sign-in-account",
  social: "sign-in-social",
  new: "sign-in-new",
  closed: "sign-in-closed",
} as const;
/** A link to no screen of the app, whose "not found" screen is pictured (host.tsx lets it settle). */
export const NOT_FOUND_PATH = "/not-a-screen";

/**
 * The team, and the parts of the workspace that only some screens read: Atlas still being set up, a group of agents
 * (Engineering, João leads),
 * an archived channel, a request to join, an invite link, an audit line, Walter's computer with two AI accounts, a
 * board with a widget and an empty one, and Ada's mission in #eng.
 */
function work(state: FakeState) {
  team(state);
  // Atlas is new: its setup checklist waits, the apps step done.
  const atlas = state.agents.find((a) => a.id === ATLAS_ID);
  if (atlas) atlas.setup = { role: null, done: ["apps"], apps: { github: "read" } };
  state.agentGroups = [
    {
      id: SECTOR_ID,
      name: "Engineering",
      agentIds: [ADA_ID, ATLAS_ID],
      color: "indigo",
      icon: "code",
      leadUserId: "u-joao",
      backupUserId: "u-walter",
    },
  ];
  state.archivedChannels = [
    {
      id: "00000000-0000-4000-8000-0000000000c9",
      name: "launch-2025",
      topic: "Last year's launch",
      visibility: "public",
      archivedAt: ago(60 * 24 * 40),
    },
  ];
  state.joinRequests = [
    {
      id: "join-bento",
      name: "Bento",
      email: "bento@example.com",
      note: "I run support at Acme.",
      verified: true,
      confirmed: true,
      createdAt: ago(90),
    } as NonNullable<FakeState["joinRequests"]>[number],
  ];
  state.invitations = [
    {
      id: INVITATION_ID,
      email: "caio@example.com",
      role: "member",
      roleIds: [],
      status: "pending",
      expiresAt: ago(-60 * 24 * 5),
      createdAt: ago(60 * 24 * 2),
      invitedBy: "Walter",
    },
  ];
  state.inviteLinks = [
    {
      id: INVITE_LINK_ID,
      url: "https://app.agentes.chat/join/acme-link",
      expiresAt: new Date(NOW.getTime() + 6 * 24 * 3_600_000).toISOString(),
      createdAt: ago(60 * 24),
      createdBy: "Walter",
      createdByUserId: "u-walter",
      waiting: 1,
      plain: true,
    },
  ];
  const consultation = {
    id: CONSULTATION_ID,
    kind: "question" as const,
    runId: "run-1",
    agentId: ADA_ID,
    consultedAgentId: ATLAS_ID,
    consultedRunId: "run-atlas-1",
    status: "answered" as const,
    waiting: null,
    question: "Did the 9 o'clock deploy change how tokens expire?",
    answer: "Yes: the deploy moved token expiry from milliseconds to seconds.",
    createdAt: ago(58),
    answeredAt: ago(55),
    expiresAt: ago(-60 * 24),
  };
  state.consultations = { [ENG_ID]: [consultation] };
  const draft = (name: string, role: string, line: string) => ({
    name,
    handle: name.toLowerCase(),
    role,
    line,
    instructions: line,
    appearance: null,
    channel: "support",
    routines: [],
    firstTask: null,
  });
  state.teamTemplates = [
    {
      id: TEMPLATE_ID,
      name: "Software and apps",
      sub: "Support, billing and code",
      description: "For a company that sells software.",
      team: {
        lead: "Two agents for Acme, both in #support.",
        agents: [
          draft("Bia", "Support", "Answers customers by email and chat."),
          draft("Caio", "Billing", "Sends invoices and chases late payments."),
        ],
        newChannels: ["support"],
        skills: [],
        weekly: null,
        approvals: "Bia's answers wait for your approval.",
        invite: [],
      },
    },
  ];
  const dm = `dm-${ADA_ID}-${ATLAS_ID}`;
  const said = (id: string, agentId: string, body: string, minutes: number) => ({
    id,
    channelId: dm,
    threadId: null,
    author: { type: "agent" as const, id: agentId },
    body,
    mentionedAgentIds: [],
    agentRunId: agentId === ADA_ID ? "run-1" : "run-atlas-1",
    createdAt: ago(minutes),
  });
  state.consultationConversations = {
    [CONSULTATION_ID]: {
      consultation,
      messages: [
        said("cm-1", ADA_ID, consultation.question, 58),
        said("cm-2", ATLAS_ID, "Checking the release notes of 2.14.", 57),
        said("cm-3", ATLAS_ID, consultation.answer, 55),
      ],
    },
  };
  state.audit = [
    {
      id: AUDIT_ID,
      at: ago(40),
      actor: { type: "agent", id: ADA_ID, name: "Ada" },
      action: "tool.call",
      target: { type: "connection", id: "conn-gh" },
      details: { kind: "tool", connector: "github", title: "Merge PR #42 into main", behind: "person" },
      runId: "run-1",
      channelId: ENG_ID,
      channel: { id: ENG_ID, name: "eng", kind: "channel" },
      onBehalfOf: { id: "u-joao", name: "João" },
      outcome: "ok",
      approval: { id: "ap-merge", status: "approved", decidedBy: { id: "u-walter", name: "Walter" } },
      secret: null,
    } as NonNullable<FakeState["audit"]>[number],
  ];
  return state;
}

const MAC_ACCOUNT = (id: string, over: Partial<MachineAccount>): MachineAccount => ({
  id,
  kind: "claude_code",
  label: `Claude ${id}`,
  named: true,
  email: "walter@example.com",
  plan: "max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  machineId: MACHINE_ID,
  computer: "Studio Mac",
  ...over,
});

/** The work world's api: the team's, Walter's computer and its AI accounts, and the boards. */
function workApi(api: ApiClient) {
  teamApi(api);
  const machines = fakeMachinesOf.get(api);
  machines?.pair({ id: MACHINE_ID, name: "Studio Mac", hostname: "studio", os: "darwin", arch: "arm64", agents: [] });
  machines?.setAiAccounts({
    accounts: [
      MAC_ACCOUNT("work", {
        label: "Work",
        plan: "team",
        usedBy: ["Ada"],
        usage: {
          windows: [
            { kind: "five_hour", usedPercent: 84, resetsAt: ago(-120) },
            { kind: "seven_day", usedPercent: 31, resetsAt: ago(-60 * 24 * 4) },
          ],
          source: "probe",
          at: ago(4),
        },
      }),
      MAC_ACCOUNT("chatgpt", { kind: "codex", label: "ChatGPT", plan: "pro", usedBy: ["Atlas"] }),
    ],
    computers: [
      {
        machineId: MACHINE_ID,
        name: "Studio Mac",
        online: true,
        mine: true,
        canAdd: true,
        keys: true,
        brains: { claude_code: true, codex: true },
        shares: { claude_code: true, codex: true, key: true },
      },
    ],
  });
  // A Pixel on the Studio Mac, Ada at work on it.
  const devices = api.devices.list.bind(api.devices);
  api.devices.list = async (orgId) => {
    const list = await devices(orgId);
    return {
      ...list,
      devices: list.devices.map((d) =>
        d.id === MACHINE_ID
          ? {
              ...d,
              phones: [
                {
                  id: PHONE_ID,
                  platform: "android" as const,
                  phoneKind: "device" as const,
                  name: "Pixel 9",
                  model: "Pixel 9",
                  osVersion: "16",
                  hostMachineId: MACHINE_ID,
                  ownerUserId: "u-walter",
                  audience: { mode: "everyone" as const, userIds: [], roleIds: [] },
                  status: { kind: "in_use" as const, agentId: ADA_ID, agentName: "Ada", userId: null, userName: null },
                  transport: "usb" as const,
                  lastSeenAt: ago(1),
                  mayUse: true,
                  mayManage: true,
                },
              ],
            }
          : d,
      ),
    };
  };
  code(api);
  api.vault = vault();
  const boards = fakeDashboardsOf.get(api);
  boards?.addBoard({
    id: BOARD_ID,
    title: "Acme today",
    audience: "workspace",
    owner: { kind: "person", id: "u-walter", name: "Walter" },
  });
  boards?.addBoard({ id: EMPTY_BOARD_ID, title: "Quarter plan", audience: "private" });
  boards?.addWidget(BOARD_ID, {
    id: WIDGET_ID,
    agentId: ADA_ID,
    title: "Revenue today",
    layout: { position: 0, w: 4, h: 2 },
    spec: exampleWidgetSpec("kpi", WIDGET_WORDS),
  });
  boards?.addWidget(BOARD_ID, {
    agentId: ATLAS_ID,
    title: "Orders by day",
    layout: { position: 1, w: 4, h: 3 },
    spec: exampleWidgetSpec("bars", WIDGET_WORDS),
  });
}

const PATCH = `@@ -12,7 +12,9 @@ export async function refresh(token: Token) {
-  if (token.expiresAt < Date.now()) {
+  // expires_at comes in seconds.
+  const expires = token.expiresAt * 1000;
+  if (expires < Date.now()) {
     return renew(token);
   }`;

/** Ada's code session in #eng, on the Studio Mac: two files changed and one commit, a file and the tree to read. */
function code(api: ApiClient) {
  const session = codeSession({
    id: SESSION_ID,
    channelId: ENG_ID,
    rootId: "m-1",
    title: "Fix the token refresh",
    repo: "acme/shop",
    branch: "agentes/ada/token-refresh",
    machineId: MACHINE_ID,
    stat: { files: 2, added: 14, removed: 3, at: ago(5) },
    createdAt: ago(50),
    lastAt: ago(5),
  });
  const changes = [
    { path: "src/auth/refresh.ts", status: "modified" as const, added: 9, removed: 2 },
    { path: "src/auth/refresh.test.ts", status: "added" as const, added: 5, removed: 1 },
  ];
  api.code.list = async () => [session];
  api.code.get = async () => session;
  api.code.git = async () => ({ uncommitted: 2, ahead: 1, upstream: true, local: false, pr: null, next: "commit" });
  api.code.gitLog = async () => ({
    branch: session.branch,
    base: { branch: "main", sha: "4f2a9c1e7b3d" },
    changes,
    changesMore: false,
    commits: [
      {
        sha: "9b1e44d2c0a7f3e5",
        short: "9b1e44d",
        subject: "Compare token expiry in seconds",
        author: "Ada",
        at: ago(20),
        files: 1,
        added: 4,
        removed: 1,
      },
    ],
    more: false,
  });
  api.code.diff = async (_orgId, _id, scope) => ({
    scope,
    base: { branch: "main", sha: "4f2a9c1e7b3d" },
    files: [
      { path: "src/auth/refresh.ts", patch: PATCH, added: 9, removed: 2 },
      { path: "src/auth/refresh.test.ts", patch: '@@ -0,0 +1,5 @@\n+test("seconds", () => {});', added: 5, removed: 1 },
    ],
    added: 14,
    removed: 3,
    truncated: false,
  });
  api.code.files = async () => ({
    paths: ["README.md", "package.json", "src/auth/refresh.ts", "src/auth/refresh.test.ts", "src/index.ts"],
    truncated: false,
    changes: changes.map(({ path, status }) => ({ path, status })),
  });
  api.code.file = async (_orgId, _id, path) => ({
    path,
    state: "ok",
    content: "export async function refresh(token: Token) {\n  const expires = token.expiresAt * 1000;\n}\n",
    size: 96,
    truncated: false,
    rev: "e3b0c442",
  });
  api.code.terminals = async () => codeTerminals();
}

/**
 * The Vault, read only (the web tests' fake has none): Walter's team login for the shop's admin, a key, his own billing
 * contact, and a 1Password connection.
 */
function vault(): NonNullable<ApiClient["vault"]> {
  const access = (patch: Partial<VaultItem["access"]> = {}): VaultItem["access"] => ({
    everyone: true,
    roleIds: [],
    userIds: [],
    allAgents: false,
    agentIds: [],
    ...patch,
  });
  const item = (patch: Partial<VaultItem> & Pick<VaultItem, "id" | "kind" | "title">): VaultItem => ({
    scope: "team",
    ownerUserId: null,
    description: "",
    website: null,
    match: "exact",
    username: null,
    keyName: null,
    keyHint: null,
    hasSecret: patch.kind !== "contact",
    contact: null,
    connectionId: null,
    sourceName: null,
    accessFromConnection: false,
    access: access(),
    missing: false,
    createdByUserId: "u-walter",
    createdByAgentId: null,
    lastUsedAt: ago(60 * 3),
    createdAt: ago(60 * 24 * 12),
    updatedAt: ago(60 * 24 * 2),
    can: { edit: true, delete: true },
    ...patch,
  });
  const overview: VaultOverview = {
    items: [
      item({
        id: VAULT_ITEM_ID,
        kind: "login",
        title: "Shop admin",
        website: "https://shop.example.com/admin",
        username: "walter@example.com",
        access: access({ agentIds: [ADA_ID] }),
      }),
      item({ id: "vault-key", kind: "key", title: "Payments", keyName: "ACME_API_KEY", keyHint: "a1b2" }),
      item({
        id: "vault-contact",
        kind: "contact",
        scope: "personal",
        ownerUserId: "u-walter",
        title: "Billing details",
        description: "Invoices for the main office",
        access: access({ everyone: false, allAgents: true }),
      }),
    ],
    connections: [
      {
        id: VAULT_CONNECTION_ID,
        kind: "onepassword",
        name: "1Password",
        scope: "team",
        ownerUserId: null,
        label: "Agents",
        config: { vaultName: "Agents" },
        access: access(),
        status: "ready",
        errorCode: null,
        itemCount: 3,
        syncedAt: ago(30),
        can: { edit: true },
      } as VaultOverview["connections"][number],
    ],
    sources: [
      {
        kind: "onepassword",
        name: "1Password",
        kinds: ["login", "key"],
        steps: ["Create a vault", "Create a service account", "Paste the token"],
        fields: [{ id: "token", kind: "secret", label: "Service account token", required: true }],
      },
    ],
    canManageTeam: true,
  };
  const read = {
    overview: async () => structuredClone(overview),
    item: async (_orgId: string, itemId: string): Promise<VaultItemDetail> => {
      const found = overview.items.find((i) => i.id === itemId);
      if (!found) throw new ApiError(404, "not_found", "Not found");
      return { ...structuredClone(found), uses: [], unreadable: false };
    },
  };
  return read as unknown as NonNullable<ApiClient["vault"]>;
}

const WIDGET_WORDS: ExampleWords = {
  days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  vsYesterday: "vs. yesterday",
  goalLine: "248 of 400",
  goalNote: "On track for the month",
  lineNote: "Last 7 days",
  rows: ["Order 4371", "Order 4402", "Order 4410"],
  rowMeta: ["3 days", "2 days", "1 day"],
  items: ["Sales are up this week.", "Two orders are late."],
  stats: ["Orders", "Refunds", "Tickets"],
  rank: ["Ada", "Atlas", "Walter", "João"],
};

/** The fixed ids of the work world (`FIXED`), found by what each item is, and Ada's mission in #eng, made. */
async function workMade(api: ApiClient): Promise<Record<string, string | undefined>> {
  const [skills, routines, pages, files, range] = await Promise.all([
    api.skills.list(ORG_ID),
    api.routines.list(ORG_ID),
    api.wiki.tree(ORG_ID),
    api.artifacts.list(ORG_ID),
    // The fake seeds its week around its clock (the app's is fixed to NOW).
    api.calendar.range(
      ORG_ID,
      new Date(Date.now() - 40 * DAY).toISOString(),
      new Date(Date.now() + 40 * DAY).toISOString(),
    ),
  ]);
  const review = skills.find((s) => s.source === "url");
  const mission = await api.missions.create(ORG_ID, {
    agentId: ADA_ID,
    goal: "An app for iPhone and Android with sign-in, a home screen and photo upload",
    title: "Mobile app",
    channelId: ENG_ID,
    threadId: "m-1",
  });
  return {
    [FIXED.skill]: review?.id,
    [FIXED.skillChange]: review?.changes?.[0]?.id,
    [FIXED.routine]: routines.find((r) => r.trigger.type === "schedule" && r.active)?.id,
    [FIXED.event]: range.events.find((e) => e.recurrence === "none" && e.participants.length > 2)?.id,
    [FIXED.mission]: mission.id,
    [FIXED.wikiPage]: pages.find((p) => p.slug === WIKI_SLUG)?.id,
    [FIXED.file]: files[0]?.id,
  };
}

const workWorld: World = { signedIn: true, state: work, prepare: workApi, made: workMade };

/** A live file of each kind in the team's Drive (the fake's live server answers their sockets), as Ada wrote them. */
async function liveMade(api: ApiClient): Promise<Record<string, string | undefined>> {
  const live = fakeLiveOf.get(api);
  if (!live) return {};
  const doc = await live.addFile(ORG_ID, {
    kind: "document",
    title: "Summer campaign brief",
    init: (y) =>
      void writeDocument(
        y,
        [
          { type: "heading", id: "h1aaaaaaaa", level: 1, runs: [{ text: "Summer campaign" }] },
          { type: "paragraph", id: "p1aaaaaaaa", runs: [{ text: "People aged 25 to 40, on their phones." }] },
          { type: "paragraph", id: "p2aaaaaaaa", list: "bullet", runs: [{ text: "Main banner" }] },
          { type: "paragraph", id: "p3aaaaaaaa", list: "bullet", runs: [{ text: "Three short videos" }] },
        ],
        SYSTEM,
      ),
  });
  const sheet = await live.addFile(ORG_ID, {
    kind: "spreadsheet",
    title: "Budget 2027",
    init: (y) => {
      const first = sheetIds(y)[0] as string;
      renameSheet(y, first, "Sheet 1", SYSTEM);
      setValues(
        y,
        { sheet: first, row: 0, col: 0 },
        [
          ["Item", "Q1", "Q2", "Q3", "Q4"],
          ["Ads", "12000", "15000", "9000", "18000"],
          ["Events", "4000", "0", "6500", "3000"],
          ["Tools", "2500", "2500", "2600", "2600"],
        ],
        sheetLocale("en-US"),
        SYSTEM,
      );
    },
  });
  const slides = await live.addFile(ORG_ID, { kind: "slides", title: "Board update" });
  const canvas = await live.addFile(ORG_ID, { kind: "canvas", title: "Onboarding flow sketch" });
  return { [LIVE.document]: doc.id, [LIVE.spreadsheet]: sheet.id, [LIVE.slides]: slides.id, [LIVE.canvas]: canvas.id };
}

/** Walter as a member of the work world: no role that administers, so the admins' screens say what he may do. */
function member(state: FakeState) {
  work(state);
  meWithRole(state, []);
  return state;
}

/**
 * The work world at its longest: names, a channel and a topic that a narrow phone must wrap or cut, an email that
 * does not break.
 */
function worst(state: FakeState) {
  work(state);
  const long = {
    ada: "Ada Lovelace, research and quarterly planning assistant",
    atlas: "Atlas Operations and Infrastructure on-call",
    joao: "João Pedro de Albuquerque Cavalcanti Ferreira",
    eng: "engineering-platform-reliability-and-incidents",
  };
  for (const agent of state.agents) agent.name = agent.id === ADA_ID ? long.ada : long.atlas;
  const joao = state.members.find((m) => m.userId === "u-joao");
  if (joao) {
    joao.name = long.joao;
    joao.email = "joao.pedro.de.albuquerque.cavalcanti.ferreira@example.com";
  }
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) {
    eng.name = long.eng;
    eng.topic = "Code, bugs, deploys, incidents, on-call handovers and everything the platform team keeps running";
  }
  const sector = state.agentGroups?.[0];
  if (sector) sector.name = "Engineering, platform reliability and incident response";
  return state;
}

export const WORLDS: Record<string, World> = {
  team: { signedIn: true, state: team, prepare: teamApi },
  work: workWorld,
  member: { ...workWorld, state: member },
  worst: { ...workWorld, state: worst },
  forms: { ...workWorld, forms: true },
  "signed-out-steps": { signedIn: false, forms: true },
  live: { signedIn: true, state: team, prepare: teamApi, made: liveMade },
  /** The team's, where the server answers these lists with an error: each screen says it couldn't load them. */
  failing: {
    signedIn: true,
    state: team,
    prepare: (api) => {
      teamApi(api);
      const refused = async (): Promise<never> => {
        throw new ApiError(500, "internal", "Something went wrong on the server.");
      };
      api.issues.list = refused;
      api.routines.list = refused;
      api.dashboards.list = refused;
      api.wiki.tree = refused;
      api.skills.list = refused;
      api.calendar.range = refused;
    },
  },
  offers: { signedIn: true, state: offers, prepare: teamApi },
  views: views(VIEW_TASK_TITLE.long),
  "views-worst": views(VIEW_TASK_TITLE.worst),
  "first-day": {
    signedIn: true,
    samples: false,
    state: (state) => {
      state.messages = [];
      state.agents = [];
      state.approvals = [];
      state.runs = [];
      state.notifications = [];
      for (const id of Object.keys(state.channelMembers))
        state.channelMembers[id] = (state.channelMembers[id] ?? []).filter((m) => m.type === "person");
      return state;
    },
  },
  working: {
    signedIn: true,
    state: (state) => {
      team(state);
      state.activeRuns = {
        [ENG_ID]: [
          {
            runId: "r-live",
            agentId: ADA_ID,
            channelId: ENG_ID,
            threadId: "m-1",
            status: "running",
            triggerMessageId: "m-1",
            startedAt: ago(1),
            createdAt: ago(1),
          },
        ],
      };
      return state;
    },
    prepare: (api) => {
      teamApi(api);
      // The fake has "working now" only beside a task manager; the phone's lists read just this.
      api.working = {
        list: async () => [
          {
            runId: "r-live",
            agentId: ADA_ID,
            channelId: ENG_ID,
            channelKind: "channel",
            channelName: "eng",
            threadId: "m-1",
            status: "running",
            startedAt: ago(1),
            createdAt: ago(1),
            label: "Login 401",
          },
        ],
      };
    },
  },
  /**
   * The notices, seen by Walter as a member: the workspace with no AI yet (Connect), Ada with none in her DM (João's
   * agent, so no way out of his), and a code session whose worktree couldn't be prepared (Try again).
   */
  failures: {
    signedIn: true,
    state: (state) => {
      team(state);
      state.aiStatus = {
        any: false,
        agents: state.agents.map((a) => ({ agentId: a.id, state: "no_ai" as const, reason: "no_key" as const })),
      };
      const org = state.me?.organizations[0];
      if (org) org.role = "member";
      const walter = state.members.find((m) => m.userId === "u-walter");
      if (walter) walter.role = "member";
      return state;
    },
    prepare: (api) => {
      teamApi(api);
      const failed: CodeSession = {
        id: FAILED_SESSION_ID,
        channelId: ENG_ID,
        rootId: "m-1",
        title: "Migrate the invoice job",
        repo: "acme/shop",
        branch: `agent/${FAILED_SESSION_ID}`,
        baseBranch: "main",
        baseFrom: null,
        agentId: ADA_ID,
        machineId: null,
        worktree: { state: "failed", error: "The repository could not be cloned.", errorCode: "github_access" },
        local: false,
        pr: null,
        stat: { files: 0, added: 0, removed: 0, at: null },
        plan: null,
        work: "failed",
        createdBy: "u-walter",
        createdAt: ago(120),
        lastAt: ago(5),
      };
      api.code.get = async () => failed;
    },
  },
  "signed-out": {
    signedIn: false,
    state: (state) => {
      state.previews = {
        [INVITE_TOKEN]: {
          orgName: "Acme",
          email: "bento@example.com",
          role: "member",
          kind: "email",
          invitedBy: "Walter",
        },
      };
      return state;
    },
  },
};
