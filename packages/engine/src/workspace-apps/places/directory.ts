/**
 * The list of the workspace's people, for an app that a person gave it (ADR 0409 §6): their names, handles, roles and time
 * zones, and nothing of whether somebody is there. Their email addresses are another yes, and are read apart (`emailsOf`).
 * Agents aren't people.
 */
import { and, type Executor, eq, gt, inArray, type SQL, schema, sql } from "@agenteschat/db";
import { accountInUse } from "../../standing";
import type { AppRef } from "../database";
import { refusal } from "../database/answers";
import type { PlaceNeed } from "./approved";
import { type BoundPlace, givesEmails, placeFor, standing } from "./readable";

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

/** Over a member and their account: whoever is in it. Out of it while they are blocked or leaving, as of an app's audience. */
const isListed = (app: AppRef) => and(eq(organizationMembers.orgId, app.orgId), accountInUse);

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
    .where(and(isListed(app), standing(place), which));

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

export interface PersonsEmail {
  id: string;
  email: string;
}
/** Whether the app was given the addresses beside the list. */
export const hasEmails = async (db: Executor, app: AppRef, declared: PlaceNeed): Promise<boolean> =>
  declared.emails === true && (await placeFor(db, app, declared)).emails;

/**
 * The email addresses of the ones of these that are in the list, which every member of the workspace sees of them. An app
 * that wasn't given them is refused, and hears it of an answer that is empty for that too: none is missing without a word.
 */
export async function emailsOf(
  db: Executor,
  app: AppRef,
  { place, declared }: { place: BoundPlace; declared: PlaceNeed },
  ids: readonly string[],
): Promise<PersonsEmail[]> {
  const found = await db
    .select({ id: users.id, email: users.email })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(and(isListed(app), givesEmails(place), inArray(organizationMembers.userId, [...ids])))
    .orderBy(organizationMembers.userId);
  if (found.length === 0 && !(await hasEmails(db, app, declared)))
    throw refusal("not_bound", { what: declared.need, reason: "emails" });
  return found;
}
