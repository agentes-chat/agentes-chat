/**
 * What a suspension of the workspace cut off of an app's executions (ADR 0405 §9, ADR 0414 §3). Such work counts for nothing
 * and is done again by itself. Whoever looks after the app reads, for some days after it lifted, that it was cut and what
 * became of it.
 */
import { APP_CUT_SHOWN_DAYS } from "@agenteschat/adapters";
import {
  and,
  type Database,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  type SQL,
  sql,
  type Transaction,
} from "@agenteschat/db";
import { suspendedOrg } from "../../standing";
import type { AppRef } from "../database";
import { type Execution, executions, holdApp, inBatches, organizations, work } from "./state";

/** What became of the work that was cut. `cut`: nothing yet, or its execution was cancelled since. */
export const APP_CUT = ["went_on", "waits", "cut"] as const;
export type AppCut = (typeof APP_CUT)[number];

/** Whether the workspace is suspended, and since when it is or isn't: until the transaction ends, nobody changes it. */
async function holdStanding(tx: Transaction, orgId: string) {
  const [org] = await tx
    .select({ isSuspended: suspendedOrg, changedAt: organizations.standingChangedAt })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .for("share");
  return org ?? null;
}

/**
 * A try that a suspension cut off is back in the line. `isHeld`: the work, for as long as that try holds it. Whoever lifts
 * the suspension meanwhile waits, and then finds this written.
 */
export async function putBackCut(tx: Transaction, ex: Pick<Execution, "id" | "orgId">, isHeld: SQL | undefined) {
  const org = await holdStanding(tx, ex.orgId);
  // It may have lifted since, which was a moment after it cut this.
  const from = org?.changedAt ?? new Date();
  const mine = tx.select({ id: work.executionId }).from(work).where(isHeld);
  await tx
    .update(executions)
    .set({ cutFrom: from, cutUntil: org?.isSuspended ? null : from })
    .where(and(eq(executions.id, ex.id), eq(executions.id, sql`(${mine})`)));
  await tx.update(work).set({ claim: null, claimedAt: null, wasCut: true }).where(isHeld);
}

/** The workspace isn't suspended any more: what was cut of this app says until when it was. */
export async function endCuts(db: Database, app: AppRef): Promise<void> {
  const isOpen = and(eq(executions.appId, app.id), isNotNull(executions.cutFrom), isNull(executions.cutUntil));
  if ((await db.$count(executions, isOpen)) === 0) return;
  await db.transaction(async (tx) => {
    const org = await holdStanding(tx, app.orgId);
    if (!org || org.isSuspended || !(await holdApp(tx, app))) return;
    // One after another by their ids, as a cancel takes them.
    const cut = await tx
      .select({ id: executions.id })
      .from(executions)
      .where(isOpen)
      .orderBy(executions.id)
      .for("no key update");
    await inBatches(cut, async (some) => {
      const ids = some.map(({ id }) => id);
      await tx.update(executions).set({ cutUntil: org.changedAt }).where(inArray(executions.id, ids));
    });
  });
}

/** It lifted, and not so long ago that nobody is told any more. */
const isShown = sql`workspace_app_executions.cut_until > now() - make_interval(days => ${sql.raw(String(APP_CUT_SHOWN_DAYS))})`;

/** Over a row of `workspace_app_executions`. Null: no suspension cut it, or that is over for long. */
export const cutSql = sql<AppCut | null>`(case when ${isShown} then case
  when workspace_app_executions.state = 'halted' then 'waits'
  when workspace_app_executions.state = 'cancelled' or exists (select 1 from workspace_app_execution_work w
    where w.execution_id = workspace_app_executions.id and w.was_cut) then 'cut'
  else 'went_on' end end)`;

export interface AppCuts {
  count: number;
  from: Date;
  until: Date;
}
/** How many executions of the app the last suspension cut off, and when that was. Null: none, or it is over for long. */
export async function cutOfApp(db: Database, app: AppRef): Promise<AppCuts | null> {
  const [last] = await db
    .select({
      count: sql<number>`count(*)::int`,
      from: sql`min(${executions.cutFrom})`.mapWith(executions.cutFrom),
      until: sql`${executions.cutUntil}`.mapWith(executions.cutUntil),
    })
    .from(executions)
    .where(and(eq(executions.appId, app.id), isNotNull(executions.cutFrom), isShown))
    .groupBy(executions.cutUntil)
    .orderBy(desc(executions.cutUntil))
    .limit(1);
  return last ?? null;
}
