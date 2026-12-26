/**
 * A certificate that is about to end (ADR 0408 §5): told 30 days before and again 7 days before, once each, in one notice for
 * a person and an app however many of them end. Whoever connects one that ends sooner saw its date then, and hears only of
 * the steps that are still ahead.
 */
import {
  and,
  type Executor,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import {
  type NotificationLatest,
  type NotificationSource,
  notify,
  resolveNotifications,
  rewriteNotification,
} from "../../notifications";
import { enqueueAppChanged } from "../database/changes";
import type { AppRef } from "../database/records";
import type { AppStateDeps } from "../states";
import { putAwaySince, resolveOthers } from "../telling";
import type { CertificateFacts } from "./certificates";

const { notifications, workspaceAppAccountFields: fields, workspaceAppAccounts: accounts } = schema;

/** In days before the end. */
const FIRST = 30;
const LAST = 7;
const ENDING = "ending";
const KIND = "workspace_app_account";

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
/** Over a field's row, by its index. */
const endsAt = sql<string>`(${fields.certificate}->>'to') collate "C"`;
export const endsBy = (when: string): SQL | undefined => and(isNotNull(fields.certificate), lte(endsAt, when));
export const endsSoon = () => and(endsBy(inDays(FIRST)), gt(endsAt, inDays(0)));

/** Over a row of the accounts: when the first certificate of one that works ends, within the first step. Null: none does. */
export const endingOf = () => sql<string | null>`case when ${accounts.broken} is null then
  (select min(${endsAt}) from ${fields} where ${fields.accountId} = ${accounts.id} and ${endsSoon()}) end`;
/** The step that whoever gives this one now has seen for themselves. */
export const stepSeen = ({ to }: Pick<CertificateFacts, "to">) =>
  to <= inDays(LAST) ? LAST : to <= inDays(FIRST) ? FIRST : null;

/** Every minute: the ones that came to a step, each once, whichever server looks. */
export async function noteEndingCertificates(tx: Executor): Promise<void> {
  const isLast = endsBy(inDays(LAST));
  const due = await tx
    .select({ accountId: fields.accountId, field: fields.field, appId: accounts.appId, orgId: accounts.orgId })
    .from(fields)
    .innerJoin(accounts, eq(accounts.id, fields.accountId))
    .where(
      and(endsSoon(), isNull(accounts.broken), or(isNull(fields.endingStep), and(isLast, gt(fields.endingStep, LAST)))),
    )
    .for("update", { of: fields, skipLocked: true });
  if (due.length === 0) return;
  const its = JSON.stringify(due.map(({ accountId, field }) => ({ accountId, field })));
  await tx
    .update(fields)
    .set({ endingStep: sql`case when ${isLast} then ${LAST}::int else ${FIRST}::int end`, endingToldAt: new Date() })
    .where(
      sql`(${fields.accountId}, ${fields.field}) in
        (select "accountId", field from jsonb_to_recordset(${its}::jsonb) as one("accountId" uuid, field text))`,
    );
  const apps = new Map(due.map(({ appId, orgId }) => [appId, { id: appId, orgId }]));
  for (const app of apps.values()) await enqueueAppChanged(tx, app);
}

type AccountRow = typeof accounts.$inferSelect;
interface Ending {
  people: string[];
  groupKey: string;
  source: NotificationSource;
  /** Of each certificate, the one that ends first before the others. */
  its: { row: AccountRow; to: string; step: number; toldAt: Date }[];
}

/** Has each person's notice say what ends now. `tellsWhom`: as for one that needs reconnecting. */
export async function tellOfEnding(
  deps: AppStateDeps,
  { id, orgId }: AppRef,
  /** Null: it is archived, or gone, and nobody hears of it. */
  name: string | null,
  tellsWhom: (row: AccountRow) => Promise<{ where: Partial<NotificationSource>; people: string[] }>,
): Promise<void> {
  const { db } = deps;
  const prefix = `app-ending:${id}:`;
  const ending =
    name === null
      ? []
      : await db
          .select({ row: accounts, to: endsAt, step: fields.endingStep, toldAt: fields.endingToldAt })
          .from(accounts)
          .innerJoin(fields, eq(fields.accountId, accounts.id))
          .where(and(eq(accounts.appId, id), isNull(accounts.broken), isNotNull(fields.endingToldAt), endsSoon()))
          .orderBy(endsAt, accounts.id);
  const notices = new Map<string, Ending>();
  for (const { row, to, step, toldAt } of ending) {
    const { where, people } = await tellsWhom(row);
    const groupKey = `${prefix}${row.personUserId ? "own" : "shared"}`;
    for (const userId of people) {
      const its = notices.get(`${userId} ${groupKey}`) ?? {
        ...{ people: [userId], groupKey, its: [] },
        source: { workspaceAppId: id, label: name ?? "", ...where },
      };
      its.its.push({ row, to, step: step ?? FIRST, toldAt: toldAt as Date });
      notices.set(`${userId} ${groupKey}`, its);
    }
  }
  await resolveOthers(deps, orgId, KIND, prefix, [...notices.values()]);
  for (const one of notices.values()) await tellOne(deps, orgId, one);
}

async function tellOne(deps: AppStateDeps, orgId: string, { people, groupKey, source, its }: Ending): Promise<void> {
  const [first] = its;
  if (!first) return;
  const { row, to } = first;
  const accountsOf = new Set(its.map(({ row }) => row.account));
  const step = Math.min(...its.map((one) => one.step));
  const latest: NotificationLatest = {
    ...{ reason: ENDING, accounts: its.length, until: to, days: step },
    // Which one it is, or of what kind they all are.
    ...(accountsOf.size === 1
      ? { title: its.length === 1 && row.key ? (row.connectedAs ?? row.key) : row.account }
      : {}),
  };
  const [open] = await deps.db
    .select()
    .from(notifications)
    .where(
      and(
        ...[eq(notifications.orgId, orgId), eq(notifications.kind, KIND), eq(notifications.groupKey, groupKey)],
        inArray(notifications.userId, people),
        isNull(notifications.doneAt),
      ),
    );
  if (open) {
    const said = open.latest as NotificationLatest;
    if (step >= (said.days ?? FIRST)) {
      const isSame = (["accounts", "until", "days", "title"] as const).every((what) => said[what] === latest[what]);
      if (!isSame) await rewriteNotification(deps, open.id, { count: 1, source, latest });
      return;
    }
    // The later step is told anew: a notice reaches a person's devices as it comes, and not as it changes.
    await resolveNotifications(deps, orgId, { ids: [open.id] });
  } else {
    const newest = new Date(Math.max(...its.map(({ toldAt }) => toldAt.getTime())));
    if ((await putAwaySince(deps.db, orgId, groupKey, people, newest)).size > 0) return;
  }
  await notify(deps, { orgId, userIds: people, kind: KIND, groupKey, waiting: true, source, latest });
}
