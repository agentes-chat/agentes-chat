/**
 * A person connects an App account (ADR 0408 §7): who may, what each field holds, and the app's own check of it before
 * anything is kept. What they type is opened again only by the server, for the one request that needs it: nothing here
 * answers a value.
 */
import {
  APP_ACCOUNT_FIELD_BYTES,
  APP_ACCOUNT_KEY_CHARS,
  APP_ACCOUNT_KEYS_SHOWN,
  APP_ACCOUNT_SAID_CHARS,
  APP_MASKED_CHARS,
  type AppAnswer,
  type KeyWrapper,
  mayStayEmpty,
} from "@agenteschat/adapters";
import {
  and,
  asc,
  count,
  type Database,
  type Executor,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  schema,
  sql,
  type Transaction,
} from "@agenteschat/db";
import { recordAudit } from "../../audit";
import { UUID } from "../../authority";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../errors";
import { adminsOf } from "../../notification-producers";
import { escapeLike } from "../../notifications";
import { can, type Membership, requireActiveMembership } from "../../organizations";
import { personLocale } from "../../requester";
import { redactCredentials } from "../../tool-detail";
import { areAppsOn } from "../../tools/scopes";
import { type ItemRow, inAudience } from "../../vault/access";
import { noteChange } from "../account-changes/state";
import { type AppCallDeps, checkAppAccount } from "../call";
import { enqueueAppChanged } from "../database/changes";
import type { AppRef } from "../database/records";
import { hideEmails } from "../places/emails";
import { appArchived, type ReachDeps, reachChanged, versionToAsk } from "../requests";
import { type AppLevel, appLevelSql, appNamed, managesApp } from "../seen";
import { clientsOf, pasteView, type SignInPaste, type SignInView, signInView } from "../sign-in/clients";
import { type SignedIn, settleSignedIn, signedInAs, signInOver } from "../sign-in/flow";
import { lifeOf, sealRefresh } from "../sign-in/renew";
import { takesInSignIn } from "../sign-in/service";
import { type AppState, appPaused, appRefusal, assertAppCanWork, stateColumns, stateOf } from "../standing";
import type { AppStateDeps } from "../states";
import type { AppVersion } from "../versions";
import { declaredView } from "../views/approved";
import {
  accountsToApprove,
  approvedAccounts,
  approvedOf,
  type DeclaredAccount,
  declaredAccounts,
  fieldsOf,
  heldAs,
  isFromFile,
  isHeld,
  isOwn,
  isServed,
  readsField,
  readsOf,
} from "./approved";
import {
  type CertificateFacts,
  isExpired,
  keptCertificate,
  type OpenedCertificate,
  openCertificateFile,
  sealCertificate,
} from "./certificates";
import { endingOf } from "./ending";
import { fullOf, isKey } from "./held";
import {
  type AccountYes,
  agreesTo,
  answeredOf,
  auditOwn,
  dropOwn,
  levelWord,
  newFields,
  newHosts,
  noteAnswered,
  noteLent,
  ownAccount,
  VIEW,
} from "./own";
import { byAccount, isLeftEmpty, isOfKind, itemsValue, lostOf, misfit, partFor, readValue, sealField } from "./service";
import { severalColumns } from "./several-csv";
import { type HeldValue, makeStandIn, maskedOf, maskText } from "./stand-ins";
import { type AccountBreak, breakAccount, mendAccount, pointerBreakSql, type VaultPart } from "./state";
import { tellOfAccounts } from "./tell";

const {
  users,
  vaultItems,
  workspaceAppAccountFields: fields,
  workspaceAppAccountSignIns: signIns,
  workspaceAppAccounts: accounts,
  workspaceAppSignInClients: clients,
  workspaceApps,
} = schema;
type AccountRow = typeof accounts.$inferSelect;
type FieldRow = typeof fields.$inferSelect;

export interface AppAccountDeps extends Omit<AppCallDeps, "db">, ReachDeps {
  db: Database;
  keyWrapper: KeyWrapper;
  keyWrappers: KeyWrapper[];
}
export interface AccountAsking {
  orgId: string;
  userId: string;
  /** Its handle or its id. */
  app: string;
}

/**
 * What a field is to hold: something typed, what of a Vault item it takes, a certificate's file with its password, or what
 * it holds already.
 */
export type AccountFieldGiven =
  | { value: string }
  | { item: string }
  | { file: Uint8Array; password: string }
  | { keep: true };

export interface AppAccountField {
  name: string;
  label: string | null;
  /** Where its value is found, in the app's words. */
  help: string | null;
  kind: "secret" | "plain" | "certificate";
  /** It may stay empty. */
  optional: boolean;
  /** The app's code reads the value itself. */
  readable: boolean;
  /** What of a Vault item it may be: null where it can only be typed. */
  takes: VaultPart | null;
  /** What it holds already, never the value. `item`: the Vault item it points at, where the reader may know of it. */
  kept: {
    item: { title: string } | null;
    vault: boolean;
    by: { id: string; name: string } | null;
    /** Of a certificate, what is no secret. */
    certificate: CertificateFacts | null;
  } | null;
}

/** How an account signs in at its service, as whoever looks at the app reads it. */
export interface AccountSignIn extends SignInView {
  /** Where the reader may paste a client for it. Null: that is for whoever manages the workspace's apps. */
  paste: SignInPaste | null;
  /** Who does, where it is one person. */
  manager: { id: string; name: string } | null;
}

/** How a person lends their own account: also while they are away, and the hosts and the fields the code reads as they saw them. */
export interface AccountLends {
  away: boolean;
  /**
   * The level they lend it at as they saw it: another one since is a later word of theirs, and stays. Null: they lent none.
   * Left out: `away` is what they say now.
   */
  was?: boolean | null;
  hosts: string[];
  fields: string[];
}
/** One account of an app, as whoever looks at the app reads it. */
export interface AppAccountView {
  account: string;
  /** Each person connects their own (`scope: "person"`): all that is said of it is the reader's. Null: it is shared. */
  own: {
    /** They lend it, or let the app's code sign in to it: of a collection, whether or not there is one of it yet. */
    lent: boolean;
    /** And also while they are away. All they have by this name is lent alike, and so is the next one. */
    away: boolean;
    /** The hosts it would go to that they have yet to agree to. */
    newHosts: string[];
    /** The fields its code would read that they have yet to agree to. Until then the app uses none of it. */
    newFields: string[];
    /** When they last took it back, where they did and haven't lent it since. */
    takenBackAt: Date | null;
  } | null;
  state: "connected" | "not_connected" | "needs_reconnect";
  /** Whether a person approved the app's use of it as its live Version declares it. Until then nobody connects it. */
  approved: boolean;
  /** Whether the live Version still declares it. */
  used: boolean;
  /** The addresses its credential goes to, and no other. */
  hosts: string[];
  connectedAs: string | null;
  connectedBy: { id: string; name: string } | null;
  connectedAt: Date | null;
  why: AccountBreak | null;
  /** With `why` the app's own word: what its code said. */
  said: string | null;
  /** What the reader may do: connect it, or fill it in anew where it is connected. */
  mayConnect: boolean;
  mayDisconnect: boolean;
  /** Whom to ask, for a reader who may not connect it. */
  ask: { id: string; name: string } | null;
  /** Where it is connected by signing in at its service, with which Sign-in client. Null: a person fills it in. */
  signIn: AccountSignIn | null;
  /** The app's own code signs in and keeps it, on this page of the app's. Null: the platform keeps it. */
  held: { at: string | null } | null;
  /**
   * Certificates of it that end within 30 days, and when the first does (ADR 0408 §5). One that a person connects for
   * themselves: the reader's. Null: none does.
   */
  ends: { at: string; count: number } | null;
  /** A collection, by the app's own keys: how many there are, and need it anew (`listAccountKeys`). Null: it is one. */
  many: {
    total: number;
    broken: number;
    /** What stands at the top of the file that fills it, for whoever may add several. */
    columns: string[] | null;
  } | null;
  /** For whoever may connect it: what they fill in, and over which connection. Of a collection: for one more of it. */
  form: { over: string | null; fields: AppAccountField[] } | null;
}

const noApp = () => new NotFoundError("This workspace has no such app", "workspace_app.not_found");
const noAccount = () => new NotFoundError("The app has no such account", "workspace_app.no_account");

interface Reader {
  app: typeof workspaceApps.$inferSelect;
  level: AppLevel | null;
  membership: Membership;
  owner: { id: string; name: string } | null;
  standing: AppState;
}
/** The app, for whoever it is open to and whoever looks after it. To anyone else it isn't there. */
export async function reading(db: Executor, { orgId, userId, app }: AccountAsking): Promise<Reader> {
  const membership = await requireActiveMembership(db, userId, orgId);
  const [found] = areAppsOn()
    ? await db
        .select({
          app: workspaceApps,
          level: appLevelSql(userId),
          ownerId: users.id,
          ownerName: users.name,
          ...stateColumns(),
        })
        .from(workspaceApps)
        .leftJoin(users, eq(users.id, workspaceApps.ownerUserId))
        .where(appNamed(orgId, app))
    : [];
  if (!found || !(found.level || managesApp(membership, userId, found.app.ownerUserId))) throw noApp();
  const owner = found.ownerId === null ? null : { id: found.ownerId, name: found.ownerName ?? "" };
  return { app: found.app, level: found.level, membership, owner, standing: stateOf(found) };
}

/**
 * Who may do what (ADR 0408 §7): the app's owner and whoever manages the workspace's apps connect one, and one that is
 * connected is replaced or disconnected by whoever connected it and by the latter. One that stopped working is the
 * owner's to mend as well.
 */
function rights(
  { app, membership, level }: Pick<Reader, "app" | "membership" | "level">,
  userId: string,
  row: AccountRow | undefined,
  /** Each person's own: theirs alone, for as long as the app is open to them. */
  isPersons: boolean,
) {
  if (isPersons) return { connect: level !== null, disconnect: row !== undefined };
  const manages = can(membership, "manage_apps");
  const connectedIt = row?.connectedByUserId === userId;
  const looksAfter = manages || app.ownerUserId === userId;
  return {
    connect: row && !row.broken ? manages || connectedIt : looksAfter || connectedIt,
    disconnect: row !== undefined && (manages || connectedIt),
  };
}

/**
 * Every account the app declares and every one that is still connected, by name. `publicUrl`: where this server is, for the
 * return address of a Sign-in client that is yet to be pasted.
 */
export async function listAppAccounts(
  db: Database,
  asking: AccountAsking,
  publicUrl: string | null = null,
): Promise<AppAccountView[]> {
  const reader = await reading(db, asking);
  const { app, membership } = reader;
  const manages = can(membership, "manage_apps");
  // Whose own the others are is nobody else's to know, whoever looks after the app.
  const isReaders = or(isNull(accounts.personUserId), eq(accounts.personUserId, asking.userId));
  const ending = endingOf();
  const isPersons = sql<boolean>`(${accounts.personUserId} is not null)`;
  const [saved, managers, version, approved, answered, rows, held, collections] = await Promise.all([
    clientsOf(db, asking.orgId),
    manages ? [] : adminsOf({ db }, asking.orgId, "manage_apps"),
    versionToAsk(db, app),
    approvedAccounts(db, app.id),
    answeredOf(db, app.id, asking.userId),
    db
      .select({ row: accounts, by: { id: users.id, name: users.name }, endsAt: ending })
      .from(accounts)
      .leftJoin(users, eq(users.id, accounts.connectedByUserId))
      .where(and(eq(accounts.appId, app.id), eq(accounts.key, ""), isReaders)),
    db
      .select({ field: fields, item: vaultItems, lost: pointerBreakSql(), by: { id: users.id, name: users.name } })
      .from(fields)
      .innerJoin(accounts, eq(accounts.id, fields.accountId))
      .leftJoin(vaultItems, eq(vaultItems.id, fields.vaultItemId))
      .leftJoin(users, eq(users.id, fields.pointedByUserId))
      .where(and(eq(accounts.appId, app.id), eq(accounts.key, ""), isReaders)),
    db
      .select({
        account: accounts.account,
        isIts: isPersons,
        total: count(),
        broken: count(accounts.broken),
        endsAt: sql<string | null>`min(${ending})`,
        ending: sql<number>`count(${ending})::int`,
        // The reader connected one of them, which is theirs to connect anew.
        mine: sql<boolean>`bool_or(${accounts.connectedByUserId} is not distinct from ${asking.userId})`,
      })
      .from(accounts)
      .where(and(eq(accounts.appId, app.id), ne(accounts.key, ""), isReaders))
      .groupBy(accounts.account, isPersons),
  ]);
  const [manager = null] =
    managers.length === 1
      ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, managers))
      : [];
  const declared = version?.declaration.accounts ?? {};
  // One that was shared and is each person's own by now, or a collection, or the other way round, is two.
  const listed = new Map<string, { name: string; isIts: boolean; isMany: boolean }>();
  const list = (one: { name: string; isIts: boolean; isMany: boolean }) => listed.set(JSON.stringify(one), one);
  for (const [name, one] of Object.entries(declared)) list({ name, isIts: isOwn(one), isMany: one.many });
  for (const { account, isIts } of collections) list({ name: account, isIts, isMany: true });
  for (const { row } of rows) {
    list({ name: row.account, isIts: row.personUserId !== null, isMany: false });
  }
  const viewer = viewerOf(asking, membership);
  return [...listed.values()].map(({ name, isIts, isMany }): AppAccountView => {
    const its = declared[name];
    const one = its && isOwn(its) === isIts && its.many === isMany ? its : undefined;
    const found = isMany
      ? undefined
      : rows.find(({ row }) => row.account === name && (row.personUserId !== null) === isIts);
    const {
      total = 0,
      broken = 0,
      mine = false,
      endsAt = found?.endsAt ?? null,
      ending: endings = 1,
    } = (isMany && collections.find((some) => some.account === name && some.isIts === isIts)) || {};
    const row = found?.row;
    const answer = isIts ? answered.get(ownAccount(name)) : undefined;
    // Two may stand by one name, each of another Version: a yes is of the one that has something.
    // One of a collection that the app itself signs in to is lent before there is any.
    const yes = (row || total > 0 || (one?.many && isHeld(one)) ? answer?.yes : null) ?? null;
    const itsFields = held.filter(({ field }) => field.accountId === row?.id);
    const may = rights(reader, asking.userId, row, isIts);
    const isApproved = one !== undefined && isApprovedNow(name, one, approved);
    const mayConnect =
      // One more of a collection that people fill in is for whoever looks after the app alone.
      (may.connect || (mine && one !== undefined && isHeld(one))) &&
      isApproved &&
      !app.archivedAt &&
      isServed(one as DeclaredAccount) &&
      reachesIts(one, reader);
    return {
      account: name,
      own: isIts
        ? {
            lent: yes !== null,
            away: answer?.yes?.away ?? false,
            newHosts: yes && one ? newHosts(one, yes) : [],
            newFields: yes && one ? newFields(one, yes) : [],
            takenBackAt: (!yes && answer?.takenBackAt) || null,
          }
        : null,
      state: row?.broken || broken > 0 ? "needs_reconnect" : row || total > 0 ? "connected" : "not_connected",
      approved: isApproved,
      used: one !== undefined,
      hosts: one?.hosts ?? approvedOf(approved, { account: name, own: isIts })?.hosts ?? [],
      connectedAs: row?.connectedAs ?? null,
      connectedBy: isIts ? null : (found?.by ?? null),
      connectedAt: row?.connectedAt ?? null,
      why: (row?.broken as AccountBreak | null | undefined) ?? null,
      said: row?.brokenSaid ?? null,
      mayConnect,
      mayDisconnect: isIts ? yes !== null : may.disconnect,
      // One that works is another person's to replace, though the reader owns the app.
      // Nor is one that is signed in to on a page of an app that isn't open to them.
      ask:
        isIts || (may.connect && reachesIts(one, reader))
          ? null
          : reader.owner?.id === asking.userId
            ? (found?.by ?? null)
            : reader.owner,
      signIn: one?.signIn
        ? {
            ...signInView(saved, app.id, one.signIn),
            paste: manages && publicUrl ? pasteView(publicUrl, app, one.signIn) : null,
            manager,
          }
        : null,
      held: one && isHeld(one) ? { at: one.reconnectAt ?? null } : null,
      ends: endsAt === null ? null : { at: endsAt, count: endings },
      many: isMany
        ? { total, broken, columns: mayConnect && one && isFromFile(one) ? severalColumns(one) : null }
        : null,
      form:
        mayConnect && one && (!isHeld(one) || isIts)
          ? { over: row?.revision ?? null, fields: fieldsToFill(one, itsFields, viewer) }
          : null,
    };
  });
}

/** Who reads what an account holds: whether they may know of the Vault item it points at. */
interface Viewer {
  userId: string;
  roleIds: readonly string[];
  manages: boolean;
}
const viewerOf = ({ userId }: AccountAsking, membership: Membership): Viewer => ({
  userId,
  roleIds: membership.roleIds,
  manages: can(membership, "manage_credentials"),
});
type HeldField = Awaited<ReturnType<typeof heldBy>>[number] & { by: { id: string; name: string } | null };
/** What a person fills in of an account, with what it holds already. What the service gives is nobody's to type. */
const fieldsToFill = (one: DeclaredAccount, held: readonly HeldField[], viewer: Viewer): AppAccountField[] =>
  (one.signIn ? [] : fieldsOf(one)).map(([name, field]) => {
    const kept = held.find((one) => one.field.field === name);
    return {
      name,
      label: field.label ?? null,
      help: field.help ?? null,
      kind: field.field,
      optional: mayStayEmpty(field),
      readable: readsField(field),
      takes: partFor(field),
      kept: kept && !lostOf(field, kept.lost) && isStillFit(kept.field, kept.item, field) ? keptOf(kept, viewer) : null,
    };
  });

/** Whether the reader could do it where it is connected: one the app signs in to by itself is made on its own page. */
const reachesIts = (one: Pick<DeclaredAccount, "auth"> | undefined, { level }: Pick<Reader, "level">) =>
  !one || !isHeld(one) || level !== null;

/** One account of a collection, as whoever may know of it reads it. */
export type AccountOfKey = Pick<
  AppAccountView,
  "connectedAs" | "connectedBy" | "connectedAt" | "why" | "said" | "mayConnect" | "mayDisconnect"
> & {
  key: string;
  /** Its certificate ends then, within 30 days. */
  endsAt: string | null;
};
/** A page of a collection, the ones that need reconnecting first, and then the ones whose certificate ends soon. */
export interface AppAccountKeys {
  keys: AccountOfKey[];
  /** What to ask the next page with. Null: there are no more. */
  next: string | null;
}

/**
 * The accounts of a collection (ADR 0408 §8): all of them for whoever looks after the app, and to anyone else it is open to
 * those they connected themselves. `own`: of one that is each person's own, where a reader gets theirs and nobody gets
 * another's, whoever looks after the app. `search`: part of a key, or of whom one is connected as.
 */
export async function listAccountKeys(
  db: Database,
  asking: AccountAsking,
  account: string,
  { search = "", after, own = false }: { search?: string; after?: string; own?: boolean } = {},
): Promise<AppAccountKeys> {
  const { reader, isConnectable } = await readingCollection(db, asking, account, own);
  const { app } = reader;
  const endsAt = endingOf();
  // Those that work come after every one that doesn't.
  const place = sql<string>`case when ${accounts.broken} is not null then '0' when ${endsAt} is not null then '1'
    else '2' end || ${accounts.key}`;
  const words = `%${escapeLike(search.trim())}%`;
  const rows = await db
    .select({ row: accounts, by: { id: users.id, name: users.name }, endsAt, place })
    .from(accounts)
    .leftJoin(users, eq(users.id, accounts.connectedByUserId))
    .where(
      and(
        ...[eq(accounts.appId, app.id), eq(accounts.account, account), ne(accounts.key, "")],
        isKnownTo(reader, asking.userId, own),
        search.trim() ? sql`(${accounts.key} ilike ${words} or ${accounts.connectedAs} ilike ${words})` : undefined,
        after ? sql`${place} collate "C" > ${after}` : undefined,
      ),
    )
    .orderBy(sql`${place} collate "C"`)
    .limit(APP_ACCOUNT_KEYS_SHOWN + 1);
  const shown = rows.slice(0, APP_ACCOUNT_KEYS_SHOWN);
  return {
    keys: shown.map(({ row, by, endsAt }) => ofKey(reader, asking.userId, { row, by, endsAt }, isConnectable)),
    next: rows.length > shown.length ? (shown.at(-1)?.place ?? null) : null,
  };
}

/** Over the accounts of a collection: whether the reader may know that one is there. */
const isKnownTo = ({ app, membership }: Reader, userId: string, own: boolean) =>
  own
    ? eq(accounts.personUserId, userId)
    : and(
        isNull(accounts.personUserId),
        managesApp(membership, userId, app.ownerUserId) ? undefined : eq(accounts.connectedByUserId, userId),
      );

/** A collection, as whoever it is open to reads it. `isConnectable`: whether one of it could be connected now. */
async function readingCollection(db: Database, asking: AccountAsking, account: string, own: boolean) {
  const reader = await reading(db, asking);
  const { app } = reader;
  const version = await versionToAsk(db, app);
  const its =
    version && Object.hasOwn(version.declaration.accounts, account) ? version.declaration.accounts[account] : undefined;
  // It was shared before this Version and is each person's own by now, or the other way round.
  const declared = its?.many && isOwn(its) === own ? its : undefined;
  const isConnectable =
    declared !== undefined &&
    !app.archivedAt &&
    isServed(declared) &&
    isApprovedNow(account, declared, await approvedAccounts(db, app.id)) &&
    reachesIts(declared, reader);
  return { reader, declared, isConnectable };
}
function ofKey(
  reader: Reader,
  userId: string,
  { row, by: connectedBy, endsAt }: { row: AccountRow; by: AccountOfKey["connectedBy"]; endsAt: string | null },
  isConnectable: boolean,
): AccountOfKey {
  const may = rights(reader, userId, row, row.personUserId !== null);
  const { key, connectedAs, connectedAt, brokenSaid: said } = row;
  const why = row.broken as AccountBreak | null;
  const its = { mayConnect: isConnectable && may.connect, mayDisconnect: may.disconnect };
  return { ...{ key, connectedAs, connectedBy, connectedAt, why, said, endsAt }, ...its };
}

/** One account of a collection, with what it holds of what people fill in, for whoever may fill it in anew. */
export async function appAccountOfKey(
  db: Database,
  asking: AccountAsking,
  account: string,
  key: string,
  /** One of each person's own (`listAccountKeys`). */
  own = false,
): Promise<AccountOfKey & Pick<AppAccountView, "form">> {
  const { reader, declared, isConnectable } = await readingCollection(db, asking, account, own);
  const { app, membership } = reader;
  const [row] = await db
    .select()
    .from(accounts)
    .where(
      and(
        ...[eq(accounts.appId, app.id), eq(accounts.account, account), eq(accounts.key, key)],
        isKnownTo(reader, asking.userId, own),
      ),
    );
  if (!key || !row) throw noAccount();
  const [by = null] = row.connectedByUserId
    ? await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, row.connectedByUserId))
    : [];
  const [at] = await db.select({ endsAt: endingOf() }).from(accounts).where(eq(accounts.id, row.id));
  const its = ofKey(reader, asking.userId, { row, by, endsAt: at?.endsAt ?? null }, isConnectable);
  if (!its.mayConnect || !declared || isHeld(declared)) return { ...its, form: null };
  const held = await db
    .select({ field: fields, item: vaultItems, lost: pointerBreakSql(), by: { id: users.id, name: users.name } })
    .from(fields)
    .leftJoin(vaultItems, eq(vaultItems.id, fields.vaultItemId))
    .leftJoin(users, eq(users.id, fields.pointedByUserId))
    .where(eq(fields.accountId, row.id));
  return { ...its, form: { over: row.revision, fields: fieldsToFill(declared, held, viewerOf(asking, membership)) } };
}

const isApprovedNow = (name: string, one: DeclaredAccount, approved: Awaited<ReturnType<typeof approvedAccounts>>) =>
  accountsToApprove(declaredAccounts({ accounts: { [name]: one } }), approved).length === 0;

const isStillFit = (row: FieldRow, item: ItemRow | null, field: DeclaredAccount["fields"][string]) =>
  isOfKind(row, field) &&
  (row.vaultPart ? item !== null : row.secretCiphertext !== null) &&
  // One that is over is asked for anew, whatever else is wrong with the account.
  !(row.certificate && isExpired(row.certificate));

function keptOf(
  { field, item, by }: { field: FieldRow; item: ItemRow | null; by: { id: string; name: string } | null },
  viewer: Viewer,
): AppAccountField["kept"] {
  if (!field.vaultPart || !item) return { item: null, vault: false, by: null, certificate: field.certificate };
  const sees = item.ownerUserId ? item.ownerUserId === viewer.userId : viewer.manages || inAudience(item, viewer);
  return { item: sees ? { title: item.title } : null, vault: true, by, certificate: null };
}

/* The Vault's items a field may point at. */

/** An item a person may point a field at: theirs, or the team's that is shared with them (ADR 0144). */
export interface AccountItem {
  id: string;
  title: string;
  kind: "login" | "key";
  personal: boolean;
  /** What of it there is to point at. The name in the clear is shown where the Vault shows it. */
  username: string | null;
  hasSecret: boolean;
}
const usableItems = (db: Executor, orgId: string, userId: string, membership: Membership) =>
  db
    .select()
    .from(vaultItems)
    .where(
      and(
        eq(vaultItems.orgId, orgId),
        // One in a connected password manager is read from there at each use, which its service limits (ADR 0408 §2).
        isNull(vaultItems.connectionId),
        inArray(vaultItems.kind, ["login", "key"]),
        or(
          eq(vaultItems.ownerUserId, userId),
          and(
            isNull(vaultItems.ownerUserId),
            or(
              eq(vaultItems.audienceEveryone, true),
              sql`${userId} = any(${vaultItems.audienceUserIds})`,
              membership.roleIds.length > 0
                ? sql`${vaultItems.audienceRoleIds} && ${sql.param(`{${membership.roleIds.join(",")}}`)}::uuid[]`
                : undefined,
            ),
          ),
        ),
        or(isNotNull(vaultItems.secretCiphertext), isNotNull(vaultItems.username)),
      ),
    )
    .orderBy(asc(vaultItems.title), asc(vaultItems.id));

export async function listAccountItems(db: Database, orgId: string, userId: string): Promise<AccountItem[]> {
  const membership = await requireActiveMembership(db, userId, orgId);
  const items = await usableItems(db, orgId, userId, membership);
  return items.map((item) => ({
    id: item.id,
    title: item.title,
    kind: item.kind as AccountItem["kind"],
    personal: item.ownerUserId !== null,
    username: item.username,
    hasSecret: item.secretCiphertext !== null,
  }));
}

/* Connecting. */

/** Why the app's own check didn't pass. Nothing was kept. */
export interface AccountCheckFailed {
  /** What the app or its service said, without a value of the account's. Null: nothing that can be shown. */
  said: string | null;
  why: "failed" | "timed_out" | "unavailable";
}

/** The same, for whoever may try again by itself. */
export interface UnansweredCheck extends AccountCheckFailed {
  /** Nobody answered, so nothing is known of the account. `wait`: the seconds until there may be an answer; null: no use. */
  unanswered?: { wait: number | null };
}

export interface AccountGiven {
  /** Of a collection, which one: the app's own key for it. */
  key?: string;
  /** The connection the person saw as they filled it in: null where there was none. Another one since is refused. */
  over: string | null;
  /** What they typed, or point at. None where they signed in at the service. */
  fields?: Record<string, AccountFieldGiven>;
  /** Their sign-in at the service that waits to be kept (`sign-in/flow.ts`). */
  signedIn?: string;
  /** Of their own account: how they lend it. One they signed in to has it from when they left for the service. */
  lends?: AccountLends;
  /** Kept without the app's own check of it. */
  unchecked?: boolean;
}

/** What a field is to hold, ready to be tried and kept. */
interface Filled {
  field: string;
  standIn: string;
  /** Null: it stays empty, or the item has none. */
  value: string | null;
  kind: HeldValue["kind"];
  /** `kept`: it pointed there before, and stays as it was. */
  item: { id: string; part: VaultPart; pointedBy: string | null; kept: boolean } | null;
  /** In place of a value: the app's code gets none of it. */
  certificate?: OpenedCertificate;
}
const isEmpty = ({ value, certificate }: Filled) => value === null && !certificate;
/** Whether what was filled in is all that a Version asks of the account: another may have gone live since. */
const isAllOf = (declared: DeclaredAccount, filled: Filled[], signedIn: SignedIn | null) =>
  (declared.signIn !== undefined) === (signedIn !== null) &&
  fieldsOf(declared).every(([name, field]) => {
    const one = filled.find((one) => one.field === name);
    if (!one || isEmpty(one)) return mayStayEmpty(field);
    return isOfKind({ certificate: one.certificate?.facts ?? null, vaultPart: one.item?.part ?? null }, field);
  });

/**
 * Connects an account, or fills one in anew. Null: it is connected. What the app's own check says against it is given back,
 * and then nothing changed: the connection before, if there was one, stays as it was.
 */
export async function connectAppAccount(
  deps: AppAccountDeps,
  asking: AccountAsking,
  account: string,
  given: AccountGiven,
  { signal }: { signal?: AbortSignal } = {},
): Promise<AccountCheckFailed | null> {
  const tried = await tryAccount(deps, asking, account, given, { signal });
  if ("why" in tried) return { said: tried.said, why: tried.why };
  if ("holds" in tried) {
    await letHold(deps, asking, account, { over: given.over, lends: given.lends ?? null });
    return null;
  }
  await keepAccount(deps, tried);
  await reachChanged(deps, asking.orgId, tried.app.id);
  return null;
}

/** An account that passed the app's own check of it, ready to be kept. */
export interface TriedAccount {
  app: AppRef;
  asking: AccountAsking;
  account: string;
  /** Which of a collection. Empty: there is one. */
  key: string;
  over: string | null;
  filled: Filled[];
  connectedAs: string | null;
  /** The app has a check of it, which was left out. */
  isUnchecked: boolean;
  signedIn: SignedIn | null;
  lends: AccountLends | null;
  /** It is kept only while the app still acts. */
  whileItActs: boolean;
}

/**
 * Has the app check an account as it was filled in, and keeps nothing of it. `holds`: there is nothing to fill in, the app
 * itself signs in. `hidesPlain`: what the check says is told with none of the plain values in it either. `whileItActs`: as of
 * `toConnect`, now and as it is kept.
 */
export async function tryAccount(
  deps: AppAccountDeps,
  asking: AccountAsking,
  account: string,
  given: AccountGiven,
  {
    signal,
    hidesPlain = false,
    whileItActs = false,
  }: { signal?: AbortSignal; hidesPlain?: boolean; whileItActs?: boolean } = {},
): Promise<TriedAccount | UnansweredCheck | { holds: true }> {
  const { db } = deps;
  const { orgId, userId } = asking;
  const { reader, version, declared, row, key } = await toConnect(db, asking, account, given.over, {
    key: given.key,
    whileItActs,
  });
  const app = { id: reader.app.id, orgId };
  if (isHeld(declared)) return { holds: true };
  if ((declared.signIn === undefined) !== (given.signedIn === undefined)) throw changedMeanwhile();
  const signedIn = given.signedIn
    ? await signedInAs(deps, asking, { id: given.signedIn, appId: app.id, account, key })
    : null;
  const lends = signedIn ? signedIn.lends : (given.lends ?? null);
  // It was shared as they opened it and is each person's own by now, or the other way round.
  if (isOwn(declared) !== (lends !== null)) throw changedMeanwhile();
  const fieldsGiven = signedIn?.fields ?? given.fields ?? {};
  const filled = await fillIn(deps, asking, reader, { app, account, declared, row, given: fieldsGiven });
  const values = filled.flatMap(({ field, standIn, value, kind, item, certificate }): HeldValue[] =>
    certificate || value === null ? [] : [{ field, standIn, value, kind, itemId: item?.id }],
  );
  const empty = filled.filter(isEmpty).map(({ field, standIn }) => ({ field, standIn }));
  const certificates = filled.flatMap(({ field, certificate }) =>
    certificate ? [{ field, kept: certificate.kept }] : [],
  );
  const its = { app, asking, account, key, over: given.over, filled, signedIn, lends, whileItActs };
  // A Paused app does nothing, its check too, and one with nothing live has no code to ask.
  const canCheck = reader.standing.state === "live" && reader.app.liveVersionId === version.id;
  if (!declared.check) return { ...its, connectedAs: null, isUnchecked: false };
  if (given.unchecked || !canCheck) return { ...its, connectedAs: null, isUnchecked: true };
  const [viewer] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const person = { id: userId, name: viewer?.name ?? "", ...(reader.level ? { level: reader.level } : {}) };
  const answer = await checkAppAccount(
    deps,
    version,
    reader.standing,
    { account, key, values, empty, certificates },
    { caller: { via: "page", person, language: await personLocale(db, userId) }, signal },
  );
  const checked = readCheck(answer, values, hidesPlain);
  if (!("why" in checked)) return { ...its, connectedAs: checked.as, isUnchecked: checked.as === null };
  if (signedIn)
    await settleSignedIn(db, signedIn.id, { ended: `check_${checked.why}`, said: checked.said, waits: true });
  return checked;
}

/** Keeps an account that was tried, unless somebody else was first or it may not be connected any more. */
export async function keepAccount(
  deps: AppAccountDeps,
  tried: TriedAccount,
  /** False: whoever keeps many of them says once that the app changed. */
  { tells = true }: { tells?: boolean } = {},
): Promise<void> {
  const { db } = deps;
  const { app, asking, account, key, over, filled, connectedAs, isUnchecked, signedIn, lends, whileItActs } = tried;
  const { orgId, userId } = asking;
  await db.transaction(async (tx) => {
    await tx.select({ id: workspaceApps.id }).from(workspaceApps).where(eq(workspaceApps.id, app.id)).for("update");
    // Before the account, as whoever removes the client takes them: two that wait for each other would both fail.
    if (signedIn)
      await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, signedIn.clientId)).for("share");
    // The check took its time: whoever connected it meanwhile, or took it back, was first.
    const now = await toConnect(tx, asking, account, over, { key: key || undefined, whileItActs });
    if (!isAllOf(now.declared, filled, signedIn)) throw changedMeanwhile();
    const id = now.row?.id ?? Bun.randomUUIDv7();
    const pointers = filled.flatMap(({ field, item }) => (item ? [{ field, ...item }] : []));
    if (pointers.length > 0) {
      const ids = pointers.map(({ id }) => id);
      // Locked, so that none is taken away between this look and what is kept of it.
      await tx.select({ id: vaultItems.id }).from(vaultItems).where(inArray(vaultItems.id, ids)).for("share");
      await tx.select({ field: fields.field }).from(fields).where(eq(fields.accountId, id)).for("update");
      const usable = await usableItems(tx, orgId, userId, now.reader.membership);
      if (pointers.some((one) => !one.kept && !usable.some(({ id }) => id === one.id))) throw noItem();
      const still = await heldBy(tx, id);
      const isKept = (one: (typeof pointers)[number]) =>
        still.some(
          ({ field, lost }) =>
            field.field === one.field &&
            field.vaultItemId === one.id &&
            !lostOf(now.declared.fields[field.field], lost),
        );
      if (pointers.some((one) => one.kept && !isKept(one))) throw changedMeanwhile();
    }
    const person = lends ? userId : null;
    if (!now.row) await checkRoom(tx, app, account, person);
    // They took all of it back while they were at the service: that was their last word.
    if (signedIn && lends?.was != null && !now.yes) throw changedMeanwhile();
    const yes = lends && agreed(now.declared, lends, now.yes);
    const set = {
      personUserId: person,
      revision: crypto.randomUUID(),
      connectedAs,
      connectedByUserId: userId,
      connectedAt: new Date(),
      broken: null,
      brokenAt: null,
      brokenSaid: null,
    };
    await tx
      .insert(accounts)
      .values({ id, orgId, appId: app.id, account, key, ...set })
      .onConflictDoUpdate({ target: accounts.id, set });
    await tx.delete(fields).where(eq(fields.accountId, id));
    for (const { field, standIn, value, item, certificate } of filled) {
      const holds = item
        ? { vaultItemId: item.id, vaultPart: item.part, pointedByUserId: item.pointedBy }
        : certificate
          ? await sealCertificate(deps.keyWrapper, { orgId, accountId: id, field }, certificate)
          : value !== null && (await sealField(deps.keyWrapper, orgId, id, field, value));
      await tx.insert(fields).values({ orgId, accountId: id, field, standIn, ...holds });
    }
    await tx.delete(signIns).where(eq(signIns.accountId, id));
    if (signedIn) await keepSignIn(tx, deps.keyWrapper, { orgId, id }, signedIn, now.declared);
    const audited = yes
      ? (more: Record<string, unknown>) =>
          auditOwn(tx, now.reader.app, { person: userId }, now.row ? "renewed" : "lent", account, {
            level: levelWord(yes.away),
            hosts: yes.agreedHosts,
            reads: yes.agreedFields,
            ...more,
          })
      : (more: Record<string, unknown>) =>
          auditAccount(tx, now.reader.app, userId, now.row ? "replaced" : "connected", account, {
            ...(key ? { key } : {}),
            ...more,
          });
    if (yes) {
      await noteLent(tx, app, userId, ownAccount(account), null, yes);
      // The others of a collection are lent as this one is from now on.
      if (key && now.yes && now.yes.away !== yes.away)
        await auditOwn(tx, now.reader.app, { person: userId }, "level_changed", account, {
          ...{ level: levelWord(yes.away), from: levelWord(now.yes.away) },
        });
    }
    await audited({
      fields: filled.filter((one) => one.item || !isEmpty(one)).length,
      ...(filled.some(({ item }) => item) ? { vault: filled.filter(({ item }) => item).length } : {}),
      ...(isUnchecked ? { unchecked: true } : {}),
    });
    const changed = { account, key, personUserId: person };
    await noteChange(tx, app, changed, now.row ? "replaced" : "connected");
    if (tells) await enqueueAppChanged(tx, app, { state: true });
  });
}

/**
 * A person lets the app hold a sign-in of theirs, which its own code makes on its page: from now on it may, and until it did
 * there is none. One the workspace shares needs nobody's word but the approval, and is there once the code signed in.
 */
async function letHold(
  deps: ReachDeps,
  asking: AccountAsking,
  account: string,
  { over, lends }: { over: string | null; lends: AccountLends | null },
): Promise<void> {
  const { orgId, userId } = asking;
  const appId = await deps.db.transaction(async (tx) => {
    const { app } = await reading(tx, asking);
    await tx.select({ id: workspaceApps.id }).from(workspaceApps).where(eq(workspaceApps.id, app.id)).for("update");
    const { declared, row, yes } = await toConnect(tx, asking, account, over);
    if (!isOwn(declared))
      throw new ConflictError("The app signs in to this account on its own page", "workspace_app.account_on_page");
    // The yes may be of the many that an earlier Version had by this name.
    if (!isHeld(declared) || !lends || row || (yes && declared.many)) throw changedMeanwhile();
    const its = agreed(declared, lends, yes);
    // Of a collection each is there once the code signed in to it, by a key that the code gives it.
    if (!declared.many) {
      await checkRoom(tx, app, account, userId);
      await tx.insert(accounts).values({
        orgId,
        appId: app.id,
        account,
        personUserId: userId,
        revision: crypto.randomUUID(),
        connectedByUserId: userId,
        broken: "unpaired",
        brokenAt: new Date(),
      });
    }
    await noteLent(tx, app, userId, ownAccount(account), null, its);
    await auditOwn(tx, app, { person: userId }, "lent", account, {
      level: levelWord(its.away),
      hosts: its.agreedHosts,
    });
    await enqueueAppChanged(tx, app, { state: true });
    return app.id;
  });
  await reachChanged(deps, orgId, appId);
}

/** What renews the account's token, and with which client. */
async function keepSignIn(
  tx: Transaction,
  wrapper: KeyWrapper,
  { orgId, id }: { orgId: string; id: string },
  { id: waits, clientId, signIn, tokens }: SignedIn,
  declared: DeclaredAccount,
) {
  // Its Version may have changed while the person was at the service, and its client while the app checked it.
  const isAsked = declared.signIn && takesInSignIn(signIn, declared.signIn);
  const [client] = await tx.select().from(clients).where(eq(clients.id, clientId));
  if (!isAsked || !client) throw changedMeanwhile();
  const [settled] = await settleSignedIn(tx, waits, { ended: "connected" });
  // Two tries to keep it at once: the first one did.
  if (!settled) throw signInOver();
  const refresh = await sealRefresh(wrapper, orgId, id, tokens.refresh);
  await tx.insert(signIns).values({
    accountId: id,
    orgId,
    clientId,
    signIn,
    ...refresh,
    ...lifeOf(tokens, settled.tradedAt ?? undefined),
    // There is nothing to renew it with.
    ...(tokens.refresh ? {} : { renewAt: null }),
  });
}

/**
 * All that has to hold for this person to connect this account now. `isHeld`: a hold is the caller's to look at. `key`: which
 * of a collection, that has none of it yet where nothing is connected `over`. Null: the ones of a file, still to be named.
 * `isAll`: what is said of a person's own by its name, however many there are.
 * `whileItActs`: a Paused app takes none either, for it can't check them.
 */
export async function toConnect(
  db: Executor,
  asking: AccountAsking,
  account: string,
  over: string | null,
  {
    isHeld: isOnHold = false,
    key: given,
    whileItActs = false,
    isAll = false,
  }: { isHeld?: boolean; key?: string | null; whileItActs?: boolean; isAll?: boolean } = {},
) {
  const reader = await reading(db, asking);
  const { app } = reader;
  const version = await versionToAsk(db, app);
  const declared =
    version && Object.hasOwn(version.declaration.accounts, account) ? version.declaration.accounts[account] : undefined;
  if (!version || !declared) throw noAccount();
  const key = given?.trim() ?? "";
  // One of a collection that its own code signs in to has no key before it does: `letHold` refuses it.
  const isKeyed = declared.many && !isHeld(declared) && !isAll;
  if (
    given === null ? !isFromFile(declared) : isKeyed ? !isKey(key) || /[\p{Cc}\p{Cs}]/u.test(key) : given !== undefined
  )
    throw new ValidationError(
      "An account that is one of many needs a key, and no other has one",
      "workspace_app.account_key_invalid",
      {
        max: APP_ACCOUNT_KEY_CHARS,
      },
    );
  const person = isOwn(declared) ? asking.userId : null;
  // One without a key was there before a Version that has many by its name.
  const row = declared.many && !key ? undefined : await rowOf(db, app.id, account, person, key);
  if (!rights(reader, asking.userId, row, isOwn(declared)).connect)
    throw new ForbiddenError("This account isn't yours to connect", "workspace_app.account_not_yours", {
      owner: reader.owner?.name ?? null,
    });
  if (app.archivedAt) throw appArchived();
  // Under a hold people take away and do not add (ADR 0414 §2).
  if (!isOnHold) await assertAppCanWork(db, app);
  if (whileItActs && reader.standing.reason) throw appPaused(reader.standing.reason);
  if (!isServed(declared))
    throw new ConflictError("This server can't connect such an account yet", "workspace_app.account_not_served");
  if (!isApprovedNow(account, declared, await approvedAccounts(db, app.id)))
    throw new ConflictError(
      "The app's use of this account waits for whoever manages the workspace's apps",
      "workspace_app.account_not_approved",
    );
  if (key && row && over === null)
    throw new ConflictError("There is an account under this key already", "workspace_app.account_key_taken", { key });
  if ((row?.revision ?? null) !== over) throw changedMeanwhile();
  const yes = person ? ((await answeredOf(db, app.id, person)).get(ownAccount(account))?.yes ?? null) : null;
  return { reader, version, declared, row, key, yes };
}

/** The account that is connected: the one the workspace shares, or a person's own. `key`: which of a collection. */
async function rowOf(db: Executor, appId: string, account: string, person: string | null, key = "") {
  const whose = person === null ? isNull(accounts.personUserId) : eq(accounts.personUserId, person);
  const [row] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.appId, appId), eq(accounts.account, account), eq(accounts.key, key), whose));
  return row;
}

/** The level a person chose, unless they said another since they saw the one it had. */
export const levelOf = ({ away, was }: AccountLends, before: AccountYes | null) =>
  before && was !== undefined && was !== before.away ? before.away : away;

/** What they agreed to before, for a Version may be gone back to, and of what they saw the hosts and the fields it has. */
const agreed = (one: DeclaredAccount, lends: AccountLends, before: AccountYes | null): AccountYes => ({
  away: levelOf(lends, before),
  agreedHosts: [
    ...new Set([...(before?.agreedHosts ?? []), ...one.hosts.filter((host) => agreesTo(lends.hosts, host))]),
  ],
  agreedFields: [
    ...new Set([...(before?.agreedFields ?? []), ...readsOf(one).filter((field) => lends.fields.includes(field))]),
  ],
});

/** The app's row is held: two people who connect at once wait for each other. */
async function checkRoom(tx: Transaction, app: AppRef, account: string, person: string | null) {
  const max = await fullOf(tx, app, account, person);
  if (max !== null)
    throw new ConflictError("The app keeps as many accounts as it may", "workspace_app.accounts_full", { max });
}

/**
 * A person lends their own account otherwise: at another level, or for the hosts and the fields they see it wants by now.
 * `over`: the connection they saw. Null: a collection, all of which is lent alike.
 */
export async function lendOwnAccount(
  deps: ReachDeps,
  asking: AccountAsking,
  account: string,
  { over, ...lends }: AccountLends & { over: string | null },
): Promise<void> {
  const { orgId, userId } = asking;
  const appId = await deps.db.transaction(async (tx) => {
    const { app } = await reading(tx, asking);
    await tx.select({ id: workspaceApps.id }).from(workspaceApps).where(eq(workspaceApps.id, app.id)).for("update");
    const { declared, yes: before } = await toConnect(tx, asking, account, over, { isHeld: true, isAll: true });
    if (!isOwn(declared) || !before) throw changedMeanwhile();
    // Under a hold it may be lent for less, and nothing else of it changes.
    const hold = await appRefusal(tx, app);
    if (hold && !(before.away && !lends.away)) throw hold;
    const now = hold ? { ...before, away: lends.away } : agreed(declared, lends, before);
    await noteLent(tx, app, userId, ownAccount(account), null, now);
    const level = levelWord(now.away);
    const hosts = now.agreedHosts.filter((host) => !before.agreedHosts.includes(host));
    const reads = now.agreedFields.filter((field) => !before.agreedFields.includes(field));
    if (before.away !== now.away)
      await auditOwn(tx, app, { person: userId }, "level_changed", account, { level, from: levelWord(before.away) });
    if (hosts.length > 0) await auditOwn(tx, app, { person: userId }, "host_agreed", account, { level, hosts });
    if (reads.length > 0) await auditOwn(tx, app, { person: userId }, "field_agreed", account, { level, reads });
    await enqueueAppChanged(tx, app, { state: true });
    return app.id;
  });
  await reachChanged(deps, orgId, appId);
}

/**
 * A person takes their own account back: what it held is gone, and whatever uses it is refused from now on. `key`: one of a
 * collection, without the rest. Left out: all they lent by this name.
 */
export async function takeBackOwnAccount(
  deps: ReachDeps,
  asking: AccountAsking,
  account: string,
  key?: string,
): Promise<void> {
  const { orgId, userId } = asking;
  const appId = await deps.db.transaction(async (tx) => {
    const { app } = await reading(tx, asking);
    const { any, over } = await dropOwn(tx, { orgId, appId: app.id, person: userId, account, key }, userId);
    if (!any) throw noAccount();
    if (over) await noteLent(tx, app, userId, ownAccount(account), new Date());
    return app.id;
  });
  await reachChanged(deps, orgId, appId);
}

/** A person answered what the card before an app's page asks, whatever they ticked: it doesn't come back by itself. */
export async function answerLending(
  deps: AppStateDeps,
  asking: AccountAsking,
  /** The accounts it asked for, and whether it asked for what they see. */
  { accounts: names, view }: { accounts: readonly string[]; view: boolean },
): Promise<AppRef> {
  const { db } = deps;
  const { app } = await reading(db, asking);
  const version = await versionToAsk(db, app);
  const own = Object.entries(version?.declaration.accounts ?? {}).filter(
    ([name, one]) => isOwn(one) && names.includes(name),
  );
  const asksView = view && version !== null && declaredView(version.declaration) !== null;
  const asked = [...own.map(([name]) => ownAccount(name)), ...(asksView ? [VIEW] : [])];
  await noteAnswered(db, app, asking.userId, asked);
  await tellOfAccounts(deps, app);
  return app;
}

const changedMeanwhile = () =>
  new ConflictError(
    "Someone else connected or disconnected this account, or a Vault item it uses, meanwhile. Nothing was changed.",
    "workspace_app.account_changed",
  );
const noItem = () =>
  new ValidationError("This Vault item isn't one you may use here", "workspace_app.account_item_unusable");

/** What an account holds, and why a field's item is no value of its any more. */
const heldBy = (db: Executor, accountId: string) =>
  db
    .select({ field: fields, item: vaultItems, lost: pointerBreakSql() })
    .from(fields)
    .leftJoin(vaultItems, eq(vaultItems.id, fields.vaultItemId))
    .where(eq(fields.accountId, accountId));

/** Each field with its value: what was typed, what an item holds, or what the account held already. */
async function fillIn(
  deps: Pick<AppAccountDeps, "db" | "keyWrappers">,
  { orgId, userId }: AccountAsking,
  { membership }: Reader,
  {
    app,
    account,
    declared,
    row,
    given,
  }: {
    app: AppRef;
    account: string;
    declared: DeclaredAccount;
    row?: AccountRow;
    given: Record<string, AccountFieldGiven>;
  },
): Promise<Filled[]> {
  const { db, keyWrappers } = deps;
  const approved = approvedOf(await approvedAccounts(db, app.id), { account, own: isOwn(declared) });
  const before = row ? await heldBy(db, row.id) : [];
  const usable = Object.values(given).some((what) => "item" in what)
    ? await usableItems(db, orgId, userId, membership)
    : [];
  const missing = (field: string) =>
    new ValidationError("Every field needs a value", "workspace_app.account_field_missing", { field });

  // One after another: the first that is refused ends it, with none of the others left to open.
  const opened = new Map<string, OpenedCertificate>();
  for (const [field, one] of fieldsOf(declared)) {
    const what = Object.hasOwn(given, field) ? given[field] : undefined;
    if (one.field === "certificate" && what && "file" in what)
      opened.set(field, await openGiven(field, what, app.orgId));
  }

  return Promise.all(
    fieldsOf(declared).map(async ([field, one]): Promise<Filled> => {
      const what = Object.hasOwn(given, field) ? given[field] : undefined;
      const had = before.find((row) => row.field.field === field);
      const kind: HeldValue["kind"] = heldAs(one, field, approved);
      const base = { field, standIn: had?.field.standIn ?? makeStandIn(), kind };
      const isOptional = mayStayEmpty(one);
      if (what && "value" in what && one.field !== "certificate") {
        // As it was typed, spaces too, but for the line breaks a paste brings along at its ends.
        const value = what.value.replace(/^[\r\n]+|[\r\n]+$/g, "");
        if (!value.trim()) {
          if (isOptional) return { ...base, value: null, item: null };
          throw missing(field);
        }
        if (Buffer.byteLength(value) > APP_ACCOUNT_FIELD_BYTES)
          throw new ValidationError("The value is too large", "workspace_app.account_field_too_large", {
            field,
            max: APP_ACCOUNT_FIELD_BYTES,
          });
        return { ...base, value, item: null };
      }
      if (one.field === "certificate") {
        const isKept = what && "keep" in what && had && isStillFit(had.field, had.item, one);
        const certificate = opened.get(field) ?? (isKept ? await keptCertificate(keyWrappers, had.field) : null);
        if (!certificate) throw missing(field);
        return { ...base, value: null, item: null, certificate };
      }
      const part = partFor(one);
      if (what && "item" in what) {
        const item = UUID.test(what.item) ? usable.find(({ id }) => id === what.item) : undefined;
        const value = item && part ? await itemsValue(keyWrappers, item, part) : null;
        if (!item || !part || (value === null && !(isOptional && hasNone(item, part)))) throw noItem();
        return { ...base, value, item: { id: item.id, part, pointedBy: userId, kept: false } };
      }
      // One that may stay empty is left as it is by whoever says nothing of it.
      if (isOptional && (!had || isLeftEmpty(had.field))) return { ...base, value: null, item: null };
      if (!had || (!what && !isOptional)) throw missing(field);
      // Whoever pointed it there may not use the item by now, or the app was taken off it: nobody else brings it back.
      if (lostOf(one, had.lost)) throw changedMeanwhile();
      const value = isStillFit(had.field, had.item, one) ? await readValue(keyWrappers, had.field, had.item) : null;
      if (value === null && !(had.item && part && hasNone(had.item, part) && isOptional)) throw missing(field);
      if (!had.item || !part) return { ...base, value, item: null };
      return { ...base, value, item: { id: had.item.id, part, pointedBy: had.field.pointedByUserId, kept: true } };
    }),
  );
}

/** An item without what a field would take of it. */
const hasNone = (item: ItemRow, part: VaultPart) =>
  (part === "username" ? item.username : item.secretCiphertext) === null;

/** The file a person gave for a field, or what is wrong with it, said of that field. */
const openGiven = (field: string, { file, password }: { file: Uint8Array; password: string }, orgId: string) =>
  openCertificateFile(file, password, { orgId }).catch((error: unknown) => {
    if (!(error instanceof ValidationError)) throw error;
    throw new ValidationError(error.message, error.code, { ...error.params, field });
  });

/** What the app's check answered, with no secret of the account's in it, whichever of its fields it is. */
function readCheck(
  answer: AppAnswer,
  values: readonly HeldValue[],
  hidesPlain: boolean,
): { as: string | null } | UnansweredCheck {
  // The name of an account may well be a plain field's own value.
  const hidden = values.filter(({ kind }) => kind !== "plain" || (hidesPlain && !answer.ok));
  const masked = maskedOf([...hidden, ...hidden.map((one) => ({ ...one, value: one.standIn }))], "•••");
  // What fails may repeat what was typed: a short one too, where it stands by itself and isn't a part of another word.
  const short = answer.ok ? [] : hidden.filter(({ value }) => value !== "" && value.length < APP_MASKED_CHARS);
  const withoutShort = (text: string) =>
    short.reduce(
      (now, { value }) =>
        now.replace(new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(value)}(?![\\p{L}\\p{N}])`, "gu"), "•••"),
      text,
    );
  const shown = (text: string) => {
    const clean = redactCredentials(withoutShort(maskText(text, masked)))
      .replace(/\s+/g, " ")
      .trim();
    return clean.length > APP_ACCOUNT_SAID_CHARS ? `${clean.slice(0, APP_ACCOUNT_SAID_CHARS - 1)}…` : clean;
  };
  if (answer.ok) {
    const { as } = (answer.value ?? {}) as { as?: unknown };
    return typeof as === "string" && as.trim() ? { as: shown(as) } : { as: null };
  }
  const { code, message, what, seconds } = answer.error;
  if (code === "timed_out") return { said: null, why: "timed_out", unanswered: { wait: null } };
  if (["unreachable", "limit_reached", "rate_limited", "stopping", "paused"].includes(code))
    return { said: null, why: "unavailable", unanswered: { wait: seconds ?? 0 } };
  const thrown = answer.logs
    .filter(({ level }) => level === "error")
    .at(-1)
    ?.text.split("\n", 1)[0];
  const said =
    message ??
    thrown?.replace(/^(?:Uncaught )?\w*Error: /, "") ??
    (code === "failed" ? "" : [code, what].filter(Boolean).join(": "));
  // What a `fetch` throws in the app's code where the service took no connection.
  const isAway = said === "fetch failed";
  return { said: shown(said) || null, why: "failed", ...(isAway ? { unanswered: { wait: 0 } } : {}) };
}

/** Disconnects an account the workspace shares: what it held is gone. `key`: which of a collection. */
export async function disconnectAppAccount(
  deps: ReachDeps,
  asking: AccountAsking,
  account: string,
  key = "",
): Promise<void> {
  const { orgId, userId } = asking;
  const appId = await deps.db.transaction(async (tx) => {
    const reader = await reading(tx, asking);
    await tx
      .select({ id: workspaceApps.id })
      .from(workspaceApps)
      .where(eq(workspaceApps.id, reader.app.id))
      .for("update");
    const row = await rowOf(tx, reader.app.id, account, null, key);
    if (!row) throw noAccount();
    if (!rights(reader, userId, row, false).disconnect)
      throw new ForbiddenError("This account isn't yours to disconnect", "workspace_app.account_not_yours", {
        owner: reader.owner?.name ?? null,
      });
    await dropAccount(tx, reader.app, row, userId);
    await enqueueAppChanged(tx, { id: reader.app.id, orgId }, { state: true });
    return reader.app.id;
  });
  await reachChanged(deps, orgId, appId);
}

type NamedApp = Pick<typeof workspaceApps.$inferSelect, "id" | "orgId" | "name" | "handle">;

/** With what it held, and its entry in the audit log. */
export async function dropAccount(tx: Transaction, app: NamedApp, row: AccountRow, userId: string | null) {
  await tx.delete(accounts).where(eq(accounts.id, row.id));
  // One of a collection goes for good: there is no place left to connect it anew.
  const what = row.key ? "removed" : "disconnected";
  await auditAccount(tx, app, userId, what, row.account, row.key ? { key: row.key } : {});
  await noteChange(tx, app, row, what);
}

/** Never a value, nor the name of a Vault item: not everyone who reads the log may know of it. */
const auditAccount = async (
  tx: Executor,
  app: NamedApp,
  userId: string | null,
  what: "connected" | "replaced" | "disconnected" | "removed",
  account: string,
  { key, ...more }: Record<string, unknown> & { key?: string } = {},
) => {
  const [said] = await hideEmails(tx, app, [key]);
  await recordAudit(tx, {
    orgId: app.orgId,
    actor: userId ? { type: "person", id: userId } : { type: "system", id: null },
    action: `workspace_app.account_${what}`,
    target: { type: "workspace_app", id: app.id },
    details: { app: app.name, handle: app.handle, account, ...(said ? { key: said } : {}), ...more },
  });
};

/**
 * A Version goes live: an account connected for other fields than it asks for, with one empty that it needs, or signed in
 * for less, needs connecting again, until one that suits it does.
 */
export async function settleAccountFields(tx: Executor, app: AppRef, declaration: AppVersion["declaration"]) {
  const held = await tx
    .select({ account: accounts, field: fields, signIn: signIns, lost: pointerBreakSql() })
    .from(accounts)
    .leftJoin(fields, eq(fields.accountId, accounts.id))
    .leftJoin(vaultItems, eq(vaultItems.id, fields.vaultItemId))
    .leftJoin(signIns, eq(signIns.accountId, accounts.id))
    .where(
      and(
        eq(accounts.appId, app.id),
        or(isNull(accounts.broken), inArray(accounts.broken, ["fields", "sign_in", "vault_empty"])),
      ),
    );
  for (const its of byAccount(held)) {
    const first = its[0] as (typeof its)[number];
    const { account: name, personUserId, key } = first.account;
    const one = Object.hasOwn(declaration.accounts, name) ? declaration.accounts[name] : undefined;
    // One it doesn't declare so any more is nothing it uses.
    if (!one || isOwn(one) !== (personUserId !== null) || one.many !== (key !== "")) continue;
    const heldRow = (name: string) => its.find(({ field }) => field?.field === name);
    const why: AccountBreak | null =
      misfit(
        one,
        first.signIn,
        its.some(({ field }) => field !== null),
      ) ??
      (fieldsOf(one).every(([name, of]) => {
        const row = heldRow(name)?.field;
        return row && !isLeftEmpty(row) ? isOfKind(row, of) : mayStayEmpty(of);
      })
        ? null
        : "fields") ??
      fieldsOf(one).reduce<AccountBreak | null>(
        (lost, [name, of]) => lost ?? lostOf(of, heldRow(name)?.lost ?? null),
        null,
      );
    if (why) await breakAccount(tx, app, first.account, why);
    else if (first.account.broken) await mendAccount(tx, app, first.account);
  }
}
