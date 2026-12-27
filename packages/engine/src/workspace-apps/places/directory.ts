/**
 * The list of the workspace's people, for an app that a person gave it (ADR 0409 §6): their names, handles, roles and time
 * zones. Never an email address, and nothing of whether somebody is there. Agents aren't people.
 */
import { and, type Executor, eq, gt, inArray, type SQL, schema, sql } from "@agenteschat/db";
import { accountInUse } from "../../standing";
import type { AppRef } from "../database";
import type { PlaceNeed } from "./approved";
import { type BoundPlace, placeFor, standing } from "./readable";

const { orgRoles, organizationMemberRoles, organizationMembers, organizationSettings, users } = schema;

export interface PersonListed {
  /** The one that stands for them wherever an app meets them. */
  id: string;
  name: string;
  handle: string | null;
  owner: boolean;
  /** By name, the highest first. */
  roles: string[];
  timeZone: string;
  /** Whom somebody from outside the workspace works for (ADR 0191), as its members see it. */
  outsideOf: string | null;
}

const rolesSql = sql<string[]>`coalesce((select array_agg(r.name order by r.position, r.name)
  from ${organizationMemberRoles} mr join ${orgRoles} r on r.id = mr.role_id and r.kind = 'custom'
  where mr.org_id = ${organizationMembers.orgId} and mr.user_id = ${organizationMembers.userId}), '{}'::text[])`;

const read = (db: Executor, app: AppRef, place: BoundPlace, which: SQL | undefined) =>
  db
    .select({
      id: users.id,
      name: users.name,
      handle: organizationMembers.handle,
      owner: sql<boolean>`${organizationMembers.role} = 'owner'`,
      roles: rolesSql,
      timeZone: sql<string>`coalesce(${organizationMembers.timezone}, ${organizationSettings.timezone}, 'UTC')`,
      outsideOf: organizationMembers.outsideOf,
    })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .leftJoin(organizationSettings, eq(organizationSettings.orgId, organizationMembers.orgId))
    // Out of it while they are blocked or leaving, as they are of an app's audience.
    .where(and(eq(organizationMembers.orgId, app.orgId), accountInUse, standing(place), which));

/** By their ids, which no change of theirs moves. */
export async function listPeople(
  db: Executor,
  app: AppRef,
  { place, declared }: { place: BoundPlace; declared: PlaceNeed },
  { after, limit }: { after?: string; limit: number },
): Promise<PersonListed[]> {
  const found = await read(db, app, place, after === undefined ? undefined : gt(organizationMembers.userId, after))
    .orderBy(organizationMembers.userId)
    .limit(limit);
  // An app that hears of nobody lets go of everybody: it isn't told so because the list was taken back in between.
  if (found.length === 0) await placeFor(db, app, declared);
  return found;
}

/** The ones of these that are in it. */
export const listedPeople = (db: Executor, app: AppRef, place: BoundPlace, ids: readonly string[]) =>
  read(db, app, place, inArray(organizationMembers.userId, [...ids]));
