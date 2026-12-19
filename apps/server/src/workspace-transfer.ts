/**
 * Moves one workspace's content from another agentes.chat server into a workspace of this one
 * (`main.ts transfer-workspace`): its people, agents, channels, DMs, threads and messages, wiki, Drive and its files,
 * tasks, routines, memory and skills, with their timestamps. The import in Settings carries only agents, skills,
 * public channels, routines and shared memory, and a backup restores a whole server, so neither merges one workspace
 * into another.
 *
 * It reads a copy of the other server's database (a restored dump, migrated to this version) and writes, in one
 * transaction, every row whose `org_id` is the source workspace into the target workspace:
 * - Ids stay as they are (UUIDs never collide across servers), except the workspace's own id, people who are already
 *   here (matched by email) and rows that already exist here under a unique key (#general, a DM with the same people,
 *   the right hand, an agent with the same handle, the everyone role): those merge into
 *   the existing row, and every reference to them, in columns, text and JSON alike, is rewritten.
 * - Tasks get new numbers after this workspace's last one; a skill or wiki page whose slug is taken here, and a
 *   browser profile whose name is, get `-<suffix>`.
 * - Rows holding secrets (connections, AI accounts, the Vault, mail, databases, buckets, webhooks, computers) are not
 *   copied: they are encrypted with the other server's key. They are listed so they can be signed in again here.
 *   Short-lived rows (sessions of sign-in, invitations, public links, queued sends) are not copied either.
 * - Rows that pointed to something not copied follow their foreign key's own `ON DELETE` rule (cascade, set null), as
 *   if that row had been deleted here, so what remains is consistent; every foreign key is checked before the commit.
 *
 * Without `commit` it runs the same transaction and rolls it back: a dry run with the same counts.
 */
import type { BlobStore } from "@agenteschat/adapters";
import { type Database, rowsOf, type SQL, sql } from "@agenteschat/db";
import { PURGED_BY_HAND } from "@agenteschat/engine";

/** Encrypted with the source server's key, or bound to a sign-in there: listed for a new sign-in, never copied. */
export const RESIGN_TABLES = [
  "provider_credentials",
  "connector_connections",
  "vault_connections",
  "vault_items",
  "mail_accounts",
  "db_connections",
  "storage_configs",
  "oauth_clients",
  "integration_apps",
  "webhook_endpoints",
  "routine_hooks",
  "agent_proxies",
  "agent_plugins",
  "machines",
  "browser_devices",
  "github_app_installations",
  "wiki_git_syncs",
  "surface_links",
] as const;

/** Short-lived or tied to the source server (its sign-ins, links, queues, usage meters): not copied. */
export const TRANSIENT_TABLES = [
  "presence_connections",
  "outbox",
  "outbox_dedupe",
  "run_tool_tokens",
  "budget_reservations",
  "machine_rpc",
  "machine_device_codes",
  "machine_connect_links",
  "machine_mcp_calls",
  "oauth_states",
  "oauth_app_requests",
  "app_tokens",
  "app_grants",
  "organization_invitations",
  "organization_invite_links",
  "organization_join_codes",
  "organization_join_code_events",
  "organization_join_requests",
  "drive_public_links",
  "drive_public_items",
  "feedback_files",
  "telegram_updates",
  "browser_device_calls",
] as const;

/** The workspace itself and its settings stay the target's; `blobs` are copied as files (`copyFiles`). */
const KEPT_TABLES = ["organizations", "organization_settings", "issue_counters", "blobs"] as const;

/** Columns a re-sign list may show: never a secret, a hash or a token. */
const SAFE_COLUMNS = [
  "id",
  "name",
  "label",
  "title",
  "kind",
  "connector",
  "provider",
  "tool_prefix",
  "address",
  "issuer",
  "plugin",
  "platform",
  "surface",
  "repo",
  "url",
  "account_login",
  "description",
  "owner_user_id",
  "agent_id",
  "routine_id",
  "status",
  "revoked_at",
  "created_at",
];

export interface TransferOptions {
  /** The source server's database (a restored, migrated copy). */
  source: Database;
  /** This server's database. */
  target: Database;
  sourceOrgId: string;
  targetOrgId: string;
  /** Source agent handle → target agent handle, for agents to merge whose handles differ. */
  mergeAgents?: Record<string, string>;
  /** Source email → target email, for people whose email differs between the servers. */
  mapUsers?: Record<string, string>;
  /** Text to replace everywhere (the source server's address → this one's). */
  replaceText?: [string, string][];
  /** Added to a slug or name already taken here (`-old`). */
  renameSuffix: string;
  /**
   * The source workspace is on this server too (two workspaces of one database): it is deleted here, in the same
   * transaction and before its copy goes in, so the copy keeps its ids. The source must then be a copy of this database
   * taken after the source workspace stopped.
   */
  sameServer?: boolean;
  /** Writes; without it the transaction is rolled back. */
  commit: boolean;
  /** Where the source's files are, and where this server keeps its own; without them files are not copied. */
  files?: { source: BlobStore; target: BlobStore };
  log?: (line: string) => void;
}

export interface TableReport {
  table: string;
  /** Rows of the source workspace. */
  source: number;
  inserted: number;
  /** Merged into a row that was already here. */
  merged: number;
  /** Not copied: secrets, short-lived rows, the workspace's own settings. */
  skipped: number;
  /** Removed after the insert because what they pointed to was not copied (their foreign key's cascade). */
  cascaded: number;
  /** Rows of the target workspace before and after. */
  before: number;
  after: number;
}

export interface TransferReport {
  committed: boolean;
  tables: TableReport[];
  people: { email: string; name: string; outcome: "matched" | "created" }[];
  merges: { table: string; from: string; to: string; key: string }[];
  renamed: { table: string; id: string; column: string; from: string; to: string }[];
  issueNumbers: { from: number; to: number }[];
  resign: { table: string; rows: Record<string, unknown>[] }[];
  /** Foreign-key columns set to null because what they pointed to was not copied. */
  nulled: { table: string; columns: string[]; rows: number }[];
  files: { prefix: string; copied: number; bytes: number }[];
  problems: string[];
}

interface Column {
  name: string;
  type: string;
  generated: boolean;
  notNull: boolean;
}
interface Table {
  name: string;
  columns: Column[];
  pk: string[];
  hasOrg: boolean;
}
interface ForeignKey {
  child: string;
  parent: string;
  columns: string[];
  parentColumns: string[];
  /** `a` no action, `r` restrict, `c` cascade, `n` set null, `d` set default. */
  onDelete: string;
  /** For `ON DELETE SET NULL (cols)`: only these. */
  setColumns: string[] | null;
}
interface Catalog {
  tables: Map<string, Table>;
  fks: ForeignKey[];
}

const ident = (name: string) => sql.raw(`"${name.replaceAll('"', '""')}"`);
const list = (names: string[]) => sql.raw(names.map((n) => `"${n.replaceAll('"', '""')}"`).join(", "));

async function rows<T>(db: Database, query: SQL): Promise<T[]> {
  return rowsOf<T>(await db.execute(query));
}

export async function readCatalog(db: Database): Promise<Catalog> {
  const cols = await rows<{ t: string; c: string; ty: string; gen: string; nn: boolean }>(
    db,
    sql`select c.relname as t, a.attname as c, format_type(a.atttypid, a.atttypmod) as ty, a.attgenerated::text as gen, a.attnotnull as nn
        from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid
        where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition and a.attnum > 0 and not a.attisdropped
        order by c.relname, a.attnum`,
  );
  const pks = await rows<{ t: string; cols: string[] }>(
    db,
    sql`select conrelid::regclass::text as t,
          array(select a.attname::text from unnest(conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = conrelid and a.attnum = k.n order by k.i) as cols
        from pg_constraint where contype = 'p' and connamespace = 'public'::regnamespace`,
  );
  const fks = await rows<{
    child: string;
    parent: string;
    cols: string[];
    pcols: string[];
    del: string;
    setcols: string[] | null;
  }>(
    db,
    sql`select conrelid::regclass::text as child, confrelid::regclass::text as parent,
          array(select a.attname::text from unnest(conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = conrelid and a.attnum = k.n order by k.i) as cols,
          array(select a.attname::text from unnest(confkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = confrelid and a.attnum = k.n order by k.i) as pcols,
          confdeltype::text as del,
          case when confdelsetcols is null then null else array(select a.attname::text from unnest(confdelsetcols) k(n) join pg_attribute a on a.attrelid = conrelid and a.attnum = k.n) end as setcols
        from pg_constraint where contype = 'f' and connamespace = 'public'::regnamespace
          and not exists (select 1 from pg_class p where p.oid = conrelid and p.relispartition)`,
  );
  const tables = new Map<string, Table>();
  for (const c of cols) {
    const t = tables.get(c.t) ?? { name: c.t, columns: [], pk: [], hasOrg: false };
    t.columns.push({ name: c.c, type: c.ty, generated: c.gen !== "", notNull: c.nn });
    if (c.c === "org_id") t.hasOrg = true;
    tables.set(c.t, t);
  }
  for (const p of pks) {
    const t = tables.get(p.t.replaceAll('"', ""));
    if (t) t.pk = p.cols;
  }
  return {
    tables,
    fks: fks.map((f) => ({
      child: f.child.replaceAll('"', ""),
      parent: f.parent.replaceAll('"', ""),
      columns: f.cols,
      parentColumns: f.pcols,
      onDelete: f.del,
      setColumns: f.setcols,
    })),
  };
}

/** Parents before children; a cycle is broken where it closes (the end's fix-up pass rewrites those references). */
export function copyOrder(catalog: Catalog, names: string[]): string[] {
  const wanted = new Set(names);
  const parents = new Map<string, string[]>();
  for (const fk of catalog.fks) {
    if (!wanted.has(fk.child) || !wanted.has(fk.parent) || fk.child === fk.parent) continue;
    parents.set(fk.child, [...(parents.get(fk.child) ?? []), fk.parent]);
  }
  const order: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (name: string) => {
    if (state.get(name)) return;
    state.set(name, "visiting");
    for (const p of [...(parents.get(name) ?? [])].sort()) visit(p);
    state.set(name, "done");
    order.push(name);
  };
  for (const name of [...names].sort()) visit(name);
  return order;
}

/** Every listed token replaced in one pass, longest first. */
function replacer(map: Map<string, string>, extra: [string, string][]): (text: string) => string {
  const pairs = [...map.entries(), ...extra].filter(([from, to]) => from && from !== to);
  if (pairs.length === 0) return (text) => text;
  const to = new Map(pairs);
  const pattern = new RegExp(
    [...to.keys()]
      .sort((a, b) => b.length - a.length)
      .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|"),
    "g",
  );
  return (text) => text.replace(pattern, (m) => to.get(m) ?? m);
}

const BATCH_ROWS = 500;

/** Copies the source workspace into the target workspace; see the file's comment. */
export async function transferWorkspace(options: TransferOptions): Promise<TransferReport> {
  const { source, target, sourceOrgId, targetOrgId } = options;
  const log = options.log ?? (() => {});
  const report: TransferReport = {
    committed: false,
    tables: [],
    people: [],
    merges: [],
    renamed: [],
    issueNumbers: [],
    resign: [],
    nulled: [],
    files: [],
    problems: [],
  };

  const catalog = await readCatalog(target);
  const sourceCatalog = await readCatalog(source);
  for (const t of catalog.tables.values()) {
    const s = sourceCatalog.tables.get(t.name);
    const missing = t.columns.filter((c) => !s?.columns.some((sc) => sc.name === c.name)).map((c) => c.name);
    if (t.hasOrg && missing.length) {
      throw new Error(
        `The source database is on another version: ${t.name} lacks ${missing.join(", ")}. Migrate the copy first (main.ts migrate with its DATABASE_URL).`,
      );
    }
  }
  const [targetOrg] = await rows<{ id: string }>(target, sql`select id from organizations where id = ${targetOrgId}`);
  if (!targetOrg) throw new Error(`No workspace ${targetOrgId} on this server.`);
  const [sourceOrg] = await rows<{ id: string }>(source, sql`select id from organizations where id = ${sourceOrgId}`);
  if (!sourceOrg) throw new Error(`No workspace ${sourceOrgId} in the source database.`);
  if (sourceOrgId === targetOrgId) throw new Error("The source and target workspaces are the same.");
  const [sourceHere] = await rows<{ id: string }>(target, sql`select id from organizations where id = ${sourceOrgId}`);
  if (sourceHere && !options.sameServer)
    throw new Error(
      `Workspace ${sourceOrgId} is on this server too: run with --same-server and a copy of this database as the source.`,
    );

  const skipped = new Set<string>([...RESIGN_TABLES, ...TRANSIENT_TABLES, ...KEPT_TABLES]);
  const orgTables = [...catalog.tables.values()].filter((t) => t.hasOrg).map((t) => t.name);
  const copied = orgTables.filter((t) => !skipped.has(t));
  const order = copyOrder(catalog, copied);

  // Source id → target id, for the workspace, people and every merged row; applied to each row's text before insert.
  const ids = new Map<string, string>([[sourceOrgId, targetOrgId]]);
  const extra = options.replaceText ?? [];
  // Merged rows by table, for the fix-up of references copied before the merge was known.
  const mergedBy = new Map<string, Map<string, string>>();
  const merge = (table: string, from: string, to: string, key: string) => {
    ids.set(from, to);
    const m = mergedBy.get(table) ?? new Map<string, string>();
    m.set(from, to);
    mergedBy.set(table, m);
    report.merges.push({ table, from, to, key });
  };

  const countOrg = async (db: Database, table: string, org: string) =>
    Number(
      (await rows<{ n: number }>(db, sql`select count(*)::int as n from ${ident(table)} where org_id = ${org}`))[0]
        ?.n ?? 0,
    );

  // What must be signed in again here, without any secret.
  for (const table of RESIGN_TABLES) {
    const t = sourceCatalog.tables.get(table);
    if (!t?.hasOrg) continue;
    const shown = t.columns.map((c) => c.name).filter((c) => SAFE_COLUMNS.includes(c));
    const found = await rows<Record<string, unknown>>(
      source,
      sql`select ${list(shown)} from ${ident(table)} where org_id = ${sourceOrgId}${
        shown.includes("created_at") ? sql` order by created_at` : sql``
      }`,
    );
    if (found.length) report.resign.push({ table, rows: found });
  }

  // People: everyone the workspace's rows point to, matched here by email, else created (without a password).
  const userIds = new Set<string>();
  for (const fk of sourceCatalog.fks) {
    if (fk.parent !== "users" || !orgTables.includes(fk.child) || skipped.has(fk.child)) continue;
    const col = fk.columns[0];
    if (!col) continue;
    for (const r of await rows<{ id: string }>(
      source,
      sql`select distinct ${ident(col)} as id from ${ident(fk.child)} where org_id = ${sourceOrgId} and ${ident(col)} is not null`,
    ))
      userIds.add(r.id);
  }
  const userMap = new Map(Object.entries(options.mapUsers ?? {}).map(([a, b]) => [a.toLowerCase(), b.toLowerCase()]));
  const sourceUsers = userIds.size
    ? await rows<{ id: string; email: string; name: string; j: string }>(
        source,
        sql`select id, email, name, row_to_json(u)::text as j from users u where id in ${sql`(${sql.join(
          [...userIds].map((id) => sql`${id}`),
          sql`, `,
        )})`}`,
      )
    : [];
  const newUsers: string[] = [];

  const sourceCounts = new Map<string, number>();
  const beforeCounts = new Map<string, number>();
  for (const table of orgTables) {
    sourceCounts.set(table, sourceCatalog.tables.has(table) ? await countOrg(source, table, sourceOrgId) : 0);
    beforeCounts.set(table, await countOrg(target, table, targetOrgId));
  }
  const inserted = new Map<string, number>();
  const mergedCount = new Map<string, number>();
  const cascaded = new Map<string, number>();

  class DryRun extends Error {}

  try {
    await target.transaction(async (tx) => {
      const db = tx as unknown as Database;
      if (sourceHere) {
        // The source workspace leaves this server first, as its deletion would (cascades and `PURGED_BY_HAND`), while
        // the foreign keys still cascade: its copy then goes in with the same ids.
        for (const table of PURGED_BY_HAND)
          await db.execute(sql`delete from ${ident(table)} where org_id = ${sourceOrgId}`);
        await db.execute(sql`delete from organizations where id = ${sourceOrgId}`);
        for (const table of orgTables) {
          const left = await countOrg(db, table, sourceOrgId);
          if (left) report.problems.push(`${table}: ${left} rows of the source workspace left after deleting it here`);
        }
        if (report.problems.length) throw new Error(`Deleting the source here:\n${report.problems.join("\n")}`);
        log(`deleted workspace ${sourceOrgId} here before its copy`);
      }
      // Rows go in parents-first, but cycles and rows that point to what is not copied need the foreign keys checked
      // at the end instead: this session's triggers (the foreign keys' too) wait, and the checks below replace them.
      await db.execute(sql`set local session_replication_role = replica`);

      for (const u of sourceUsers) {
        const email = userMap.get(u.email.toLowerCase()) ?? u.email.toLowerCase();
        const [here] = await rows<{ id: string }>(db, sql`select id from users where lower(email) = ${email}`);
        if (here) {
          if (here.id !== u.id) ids.set(u.id, here.id);
          report.people.push({ email: u.email, name: u.name, outcome: "matched" });
          continue;
        }
        const [taken] = await rows<{ id: string }>(db, sql`select id from users where id = ${u.id}`);
        if (taken) throw new Error(`Person ${u.email}: their id is already someone else's here.`);
        const userTable = catalog.tables.get("users");
        const cols = userTable?.columns.filter((c) => !c.generated).map((c) => c.name) ?? [];
        await db.execute(
          sql`insert into users (${list(cols)}) select ${list(cols)} from json_populate_record(null::users, ${u.j}::json)`,
        );
        newUsers.push(u.id);
        report.people.push({ email: u.email, name: u.name, outcome: "created" });
      }

      // Agents merged by an explicit handle pair, and the right hand into this workspace's own.
      const agentPairs = Object.entries(options.mergeAgents ?? {});
      for (const [from, to] of agentPairs) {
        const [s] = await rows<{ id: string }>(
          source,
          sql`select id from agents where org_id = ${sourceOrgId} and handle = ${from}`,
        );
        const [t] = await rows<{ id: string }>(
          db,
          sql`select id from agents where org_id = ${targetOrgId} and handle = ${to}`,
        );
        if (!s || !t)
          throw new Error(`Merge @${from} into @${to}: ${!s ? `no @${from} in the source` : `no @${to} here`}.`);
        merge("agents", s.id, t.id, `@${from} → @${to}`);
      }

      let lastIssue = Number(
        (await rows<{ last: number }>(db, sql`select last from issue_counters where org_id = ${targetOrgId}`))[0]
          ?.last ?? 0,
      );
      const maxIssue = Number(
        (
          await rows<{ n: number }>(
            db,
            sql`select coalesce(max(number), 0)::int as n from issues where org_id = ${targetOrgId}`,
          )
        )[0]?.n ?? 0,
      );
      lastIssue = Math.max(lastIssue, maxIssue);

      for (const table of order) {
        const t = catalog.tables.get(table);
        if (!t || !sourceCatalog.tables.has(table)) continue;
        const cols = t.columns.filter((c) => !c.generated).map((c) => c.name);
        // Pages follow the primary key; tasks follow their numbers, so their new numbers keep the same order.
        const pk = [...(table === "issues" ? ["number"] : []), ...(t.pk.length ? t.pk : cols)];
        const rewrite = replacer(ids, extra);
        let last: string | null = null;
        let insertedHere = 0;
        let mergedHere = 0;
        for (;;) {
          const page: { j: string }[] = await rows<{ j: string }>(
            source,
            sql`select row_to_json(s)::text as j from ${ident(table)} s where org_id = ${sourceOrgId}
                ${last === null ? sql`` : sql`and (${list(pk)}) > (select ${list(pk)} from json_populate_record(null::${ident(table)}, ${last}::json))`}
                order by ${list(pk)} limit ${BATCH_ROWS}`,
          );
          if (page.length === 0) break;
          last = page[page.length - 1]?.j ?? null;
          const batch: Record<string, unknown>[] = [];
          for (const { j } of page) {
            const row = JSON.parse(rewrite(j)) as Record<string, unknown>;
            const id = typeof row.id === "string" ? row.id : null;
            const original = id ? ((JSON.parse(j) as { id: string }).id ?? id) : null;
            if (original && ids.has(original) && ids.get(original) !== original) {
              // Already merged by an explicit pair (agents).
              mergedHere++;
              continue;
            }
            row.org_id = targetOrgId;
            if (table === "issues" && typeof row.number === "number") {
              lastIssue++;
              report.issueNumbers.push({ from: row.number, to: lastIssue });
              row.number = lastIssue;
            }
            // A DM's key lists its people and agents sorted: new ids may sort differently, and the sorted key is
            // what finds the same conversation here.
            if (table === "channels" && typeof row.dm_key === "string")
              row.dm_key = [...new Set(row.dm_key.split("|"))].sort().join("|");
            if (table === "dashboards" && row.workspace_default === true) row.workspace_default = false;
            if (table === "right_hand_seats" && row.agent_folder === true) row.agent_folder = false;
            batch.push(row);
          }
          // The whole page at once; only the rows a unique key turned away are looked at one by one.
          const byId = t.pk.length === 1 && t.pk[0] === "id";
          let left: Record<string, unknown>[] = batch;
          if (table !== "organization_members" && batch.length) {
            const went = rowsOf<{ id: string | null }>(
              await db.execute(
                sql`insert into ${ident(table)} (${list(cols)})
                    select ${list(cols)} from json_populate_recordset(null::${ident(table)}, ${JSON.stringify(batch)}::json)
                    on conflict do nothing returning ${byId ? sql`id::text` : sql`null::text`} as id`,
              ),
            );
            insertedHere += went.length;
            if (byId) {
              const ok = new Set(went.map((w) => w.id));
              left = batch.filter((r) => !ok.has(String(r.id)));
            } else {
              // A link or a tally keyed by what it links (a membership, a reaction, a day's usage): already here.
              mergedHere += batch.length - went.length;
              left = [];
            }
          }
          for (const row of left) {
            if (table === "organization_members" && (await insertRow(db, table, cols, row))) {
              insertedHere++;
              continue;
            }
            // A unique key is taken here: rename what may be renamed, else merge into the row that holds it.
            const rename = RENAME[table];
            if (rename) {
              const from = String(row[rename]);
              for (let n = 1; n < 100; n++) {
                const to = `${from}-${options.renameSuffix}${n === 1 ? "" : `-${n}`}`;
                if (await insertRow(db, table, cols, { ...row, [rename]: to })) {
                  report.renamed.push({ table, id: String(row.id), column: rename, from, to });
                  insertedHere++;
                  break;
                }
                if (n === 99) throw new Error(`${table} ${row.id}: no free ${rename} for ${from}.`);
              }
              continue;
            }
            if (table === "organization_members" && typeof row.handle === "string") {
              // The person's handle is someone else's here: the person is new here, so the handle moves.
              const [member] = await rows<{ n: number }>(
                db,
                sql`select count(*)::int as n from organization_members where org_id = ${targetOrgId} and user_id = ${String(row.user_id)}`,
              );
              if (!member?.n) {
                let ok = false;
                for (let n = 2; n < 100 && !ok; n++)
                  ok = await insertRow(db, table, cols, { ...row, handle: `${row.handle}${n}` });
                if (ok) {
                  insertedHere++;
                  continue;
                }
              } else {
                mergedHere++;
                continue;
              }
            }
            const existing = await conflictingRow(db, table, t, row);
            if (existing && t.pk.length === 1 && t.pk[0] === "id" && typeof row.id === "string") {
              if (existing.id === row.id) throw new Error(`${table} ${row.id}: that id is already here.`);
              merge(table, row.id, existing.id, existing.key);
              mergedHere++;
            } else if (existing) {
              // A link or a tally keyed by what it links (a membership, a reaction, a day's usage): it is already here.
              mergedHere++;
            } else {
              throw new Error(
                `${table}: a row could not be inserted and nothing here holds its key: ${JSON.stringify(row).slice(0, 300)}`,
              );
            }
          }
          if (page.length < BATCH_ROWS) break;
        }
        inserted.set(table, insertedHere);
        mergedCount.set(table, mergedHere);
        log(`${table}: ${insertedHere} copied, ${mergedHere} merged`);
      }

      // References to merged rows copied before the merge was known (the rows of a cycle).
      for (const fk of catalog.fks) {
        const m = mergedBy.get(fk.parent);
        if (!m || !copied.includes(fk.child)) continue;
        const col = fk.columns.find((c) => c !== "org_id");
        if (!col) continue;
        for (const [from, to] of m) {
          await db.execute(
            sql`update ${ident(fk.child)} set ${ident(col)} = ${to} where org_id = ${targetOrgId} and ${ident(col)}::text = ${from}`,
          );
        }
      }

      // What pointed to rows that were not copied follows its foreign key's ON DELETE, until nothing changes.
      const nulled = new Map<string, number>();
      for (let pass = 0; pass < 50; pass++) {
        let changed = 0;
        for (const fk of catalog.fks) {
          if (!copied.includes(fk.child)) continue;
          const child = catalog.tables.get(fk.child);
          if (!child) continue;
          const dangling = sql`c.org_id = ${targetOrgId} and ${sql.join(
            fk.columns.map((c) => sql`c.${ident(c)} is not null`),
            sql` and `,
          )} and not exists (select 1 from ${ident(fk.parent)} p where ${sql.join(
            fk.columns.map((c, i) => sql`p.${ident(fk.parentColumns[i] ?? c)} = c.${ident(c)}`),
            sql` and `,
          )})`;
          // Cascade deletes the row. Otherwise the reference is cleared where it may be: the apps clear it before
          // they delete what a NO ACTION key points to (an agent's computer), and SET NULL says so itself.
          const own = (fk.onDelete === "n" && fk.setColumns ? fk.setColumns : fk.columns).filter((c) => c !== "org_id");
          const required = own.some((c) => child.columns.find((col) => col.name === c)?.notNull);
          const setNull = fk.onDelete === "c" || required ? [] : own;
          if (setNull.length) {
            const n = rowsOf<unknown>(
              await db.execute(
                sql`update ${ident(fk.child)} c set ${sql.join(
                  setNull.map((c) => sql`${ident(c)} = null`),
                  sql`, `,
                )} where ${dangling} returning 1`,
              ),
            ).length;
            if (n) {
              const key = `${fk.child}(${setNull.join(", ")})`;
              nulled.set(key, (nulled.get(key) ?? 0) + n);
              changed += n;
            }
          } else {
            const n = rowsOf<unknown>(
              await db.execute(sql`delete from ${ident(fk.child)} c where ${dangling} returning 1`),
            ).length;
            if (n) {
              cascaded.set(fk.child, (cascaded.get(fk.child) ?? 0) + n);
              changed += n;
            }
          }
        }
        if (!changed) break;
        if (pass === 49) throw new Error("References kept changing after 50 passes.");
      }
      report.nulled = [...nulled].map(([key, n]) => {
        const [table = "", cols = ""] = key.split("(");
        return { table, columns: cols.replace(")", "").split(", "), rows: n };
      });

      // Every foreign key of the target workspace's rows holds (what the triggers would have checked).
      for (const fk of catalog.fks) {
        const child = catalog.tables.get(fk.child);
        if (!child?.hasOrg) continue;
        const [bad] = await rows<{ n: number }>(
          db,
          sql`select count(*)::int as n from ${ident(fk.child)} c where c.org_id = ${targetOrgId} and ${sql.join(
            fk.columns.map((c) => sql`c.${ident(c)} is not null`),
            sql` and `,
          )} and not exists (select 1 from ${ident(fk.parent)} p where ${sql.join(
            fk.columns.map((c, i) => sql`p.${ident(fk.parentColumns[i] ?? c)} = c.${ident(c)}`),
            sql` and `,
          )})`,
        );
        if (bad?.n)
          report.problems.push(`${fk.child}(${fk.columns.join(", ")}) → ${fk.parent}: ${bad.n} rows point nowhere`);
      }
      if (report.problems.length) throw new Error(`Foreign keys broken:\n${report.problems.join("\n")}`);

      await db.execute(
        sql`insert into issue_counters (org_id, last) values (${targetOrgId}, ${lastIssue})
            on conflict (org_id) do update set last = greatest(issue_counters.last, excluded.last)`,
      );

      for (const table of orgTables) {
        const after = await countOrg(db, table, targetOrgId);
        const src = sourceCounts.get(table) ?? 0;
        if (!src && !(beforeCounts.get(table) ?? 0)) continue;
        report.tables.push({
          table,
          source: src,
          inserted: inserted.get(table) ?? 0,
          merged: mergedCount.get(table) ?? 0,
          skipped: skipped.has(table) ? src : 0,
          cascaded: cascaded.get(table) ?? 0,
          before: beforeCounts.get(table) ?? 0,
          after,
        });
      }
      for (const r of report.tables) {
        if (skipped.has(r.table)) continue;
        if (r.source !== r.inserted + r.merged)
          report.problems.push(`${r.table}: ${r.source} in the source, ${r.inserted} copied + ${r.merged} merged`);
        if (r.after !== r.before + r.inserted - r.cascaded)
          report.problems.push(
            `${r.table}: ${r.before} before + ${r.inserted} copied - ${r.cascaded} cascaded ≠ ${r.after} after`,
          );
      }
      if (report.problems.length) throw new Error(`Counts don't add up:\n${report.problems.join("\n")}`);

      if (!options.commit) throw new DryRun();
    });
    report.committed = true;
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  }

  if (options.files) {
    const prefixes = [
      [`orgs/${sourceOrgId}/`, `orgs/${targetOrgId}/`],
      [`org-logos/${sourceOrgId}/`, `org-logos/${targetOrgId}/`],
      ...newUsers.map((id) => [`avatars/${id}/`, `avatars/${id}/`]),
    ] as const;
    for (const [from, to] of prefixes) {
      const keys = await options.files.source.list(from, 10_000_000);
      let bytes = 0;
      let count = 0;
      for (const key of keys) {
        const object = await options.files.source.get(key);
        if (!object) {
          report.problems.push(`file ${key}: listed but not readable`);
          continue;
        }
        bytes += object.body.byteLength;
        count++;
        if (report.committed)
          await options.files.target.put(to + key.slice(from.length), object.body, { contentType: object.contentType });
      }
      report.files.push({ prefix: from, copied: count, bytes });
    }
  }
  return report;
}

/** The column renamed when its unique value is taken here. */
const RENAME: Record<string, string> = { skills: "slug", wiki_pages: "slug", browser_profiles: "name" };

/** Inserts one row unless a unique key of it is already taken; whether it went in. */
async function insertRow(db: Database, table: string, cols: string[], row: Record<string, unknown>): Promise<boolean> {
  const result = await db.execute(
    sql`insert into ${ident(table)} (${list(cols)})
        select ${list(cols)} from json_populate_record(null::${ident(table)}, ${JSON.stringify(row)}::json)
        on conflict do nothing returning 1`,
  );
  return rowsOf<unknown>(result).length > 0;
}

/** The row here that holds one of `row`'s unique keys (the indexes' own expressions, conditions and null rules). */
async function conflictingRow(
  db: Database,
  table: string,
  t: Table,
  row: Record<string, unknown>,
): Promise<{ id: string; key: string } | null> {
  const indexes = await rows<{ name: string; exprs: string[]; pred: string | null; nnd: boolean }>(
    db,
    sql`select c.relname as name,
          array(select pg_get_indexdef(i.indexrelid, k, true) from generate_series(1, i.indnkeyatts) k) as exprs,
          pg_get_expr(i.indpred, i.indrelid, true) as pred,
          i.indnullsnotdistinct as nnd
        from pg_index i join pg_class c on c.oid = i.indexrelid
        where i.indrelid = ${table}::regclass and i.indisunique and not i.indisprimary`,
  );
  const json = JSON.stringify(row);
  const idCol = t.pk.length === 1 ? t.pk[0] : null;
  for (const index of indexes) {
    const key = sql.raw(`array[${index.exprs.map((e) => `(${e})::text`).join(", ")}]`);
    const pred = index.pred ? sql.raw(`(${index.pred})`) : sql`true`;
    // The row's own key, and whether the index covers it at all.
    const [mine] = await rows<{ k: string; covered: boolean; nulls: boolean }>(
      db,
      sql`select array_to_json(${key})::text as k, coalesce(${pred}, false) as covered, array_position(${key}, null) is not null as nulls
          from json_populate_record(null::${ident(table)}, ${json}::json) t`,
    );
    if (!mine?.covered || (mine.nulls && !index.nnd)) continue;
    const found = await rows<{ id: string | null; org: string | null }>(
      db,
      sql`select ${idCol ? sql`t.${ident(idCol)}::text` : sql`null::text`} as id, ${t.hasOrg ? sql`t.org_id::text` : sql`null::text`} as org
          from ${ident(table)} t
          where ${pred} and ${key} is not distinct from array(select v from json_array_elements_text(${mine.k}::json) with ordinality e(v, n) order by n)
          limit 1`,
    );
    const hit = found[0];
    if (!hit) continue;
    if (t.hasOrg && hit.org !== row.org_id)
      throw new Error(`${table}: its key ${index.name} is held by another workspace's row here.`);
    return { id: hit.id ?? "", key: index.name };
  }
  return null;
}
