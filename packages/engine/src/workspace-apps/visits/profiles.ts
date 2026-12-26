/**
 * The browser profiles an app keeps on its computer (ADR 0411 §7), as the server knows of them: by a digest of the key its
 * code gave. They are on the computer alone, and what the server writes down is only what has yet to go there.
 */
import { createHash } from "node:crypto";
import { and, type Executor, eq, inArray, isNull, or, schema } from "@agenteschat/db";
import type { AppRef } from "../database";
import { createOwed, type OwedDeps } from "../owed";
import { browsers, visits } from "./state";

const {
  machines,
  workspaceApps,
  workspaceAppBrowserRemovals: removals,
  workspaceAppProfileAccounts: profileAccounts,
} = schema;

/** What a computer is told in place of the key, which is often a client's name or number. */
export const profileDigest = ({ id }: Pick<AppRef, "id">, key: string) =>
  createHash("sha256").update(`${id}\n${key}`).digest("hex");

/** An app and the tests of its Versions, each of which keeps profiles of its own (ADR 0412 §6). */
export async function withTests(tx: Executor, { id, orgId }: AppRef): Promise<AppRef[]> {
  const its = and(eq(workspaceApps.testOf, id), isNull(workspaceApps.deletedAt));
  const tests = await tx.select({ id: workspaceApps.id, orgId: workspaceApps.orgId }).from(workspaceApps).where(its);
  return [{ id, orgId }, ...tests];
}

/** Writes down that a computer has to let go of a profile of an app's, or of all of it. */
export async function oweRemoval(tx: Executor, { id: appId, orgId }: AppRef, machineIds: string[], profile?: string) {
  if (machineIds.length === 0) return;
  // All of it says each of them too.
  if (!profile)
    await tx.delete(removals).where(and(eq(removals.appId, appId), inArray(removals.machineId, machineIds)));
  await tx
    .insert(removals)
    .values([...new Set(machineIds)].map((machineId) => ({ orgId, appId, machineId, profile: profile ?? null })))
    .onConflictDoNothing();
  // What was typed there goes with it. Nothing opens there before it did (`isClear`).
  const which = profile ? eq(profileAccounts.profile, profile) : undefined;
  await tx.delete(profileAccounts).where(and(eq(profileAccounts.appId, appId), which));
}
/**
 * The computers that an app has browsers on, for all it keeps there to go: it is deleted, or it is a test that ended, whose
 * profiles are its own and where it opened one.
 */
export async function leaveComputers(tx: Executor, app: AppRef) {
  const bound = tx.select({ id: browsers.machineId }).from(browsers).where(eq(browsers.appId, app.id));
  // A Visit's row outlives its computer's, to which nothing is owed any more.
  const opened = tx
    .select({ id: machines.id })
    .from(visits)
    .innerJoin(machines, eq(machines.id, visits.machineId))
    .where(eq(visits.appId, app.id));
  const has = await bound.union(opened);
  await oweRemoval(
    tx,
    app,
    has.map(({ id }) => id),
  );
}

export function createProfileRemovals(deps: OwedDeps) {
  const { db, machines: hub } = deps;
  const { ask, ...owed } = createOwed(deps, {
    table: removals,
    call: ({ machineId, appId: app, profile }, options): Promise<unknown> =>
      profile
        ? hub.call(machineId, { op: "visit.profile.delete", app, key: profile }, options)
        : hub.call(machineId, { op: "visit.forget", app }, options),
    done: ({ id }) => db.delete(removals).where(eq(removals.id, id)),
    since: "none",
    stays: "an app's browser profiles are on a computer still",
  });
  return {
    ...owed,
    /** Whether nothing an app opens there now could be taken by a removal from before. It has those done first. */
    async isClear({ id }: AppRef, machineId: string, profile?: string): Promise<boolean> {
      const its = [eq(removals.appId, id), eq(removals.machineId, machineId)];
      const which = profile ? or(isNull(removals.profile), eq(removals.profile, profile)) : isNull(removals.profile);
      const left = await db
        .select()
        .from(removals)
        .where(and(...its, which));
      return (await Promise.all(left.map((one) => ask(one)))).every(Boolean);
    },
  };
}
