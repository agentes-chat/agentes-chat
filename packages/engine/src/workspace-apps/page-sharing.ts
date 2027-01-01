/**
 * What a person types or sends on an app's page, from a phone that asks before anything goes to AI (ADR 0346): it waits
 * for their yes where the app can hand it to an agent, and only there. An app that no agent has to do with never asks,
 * as a conversation between people doesn't.
 */
import { and, type Database, type Executor, eq, isNotNull, isNull, or, rowsOf, schema, sql } from "@agenteschat/db";
import { requireAiSharing, sharingAsked } from "../ai-sharing";
import { type AppRef, appItself } from "./database/records";
import { postsThereSql } from "./places/approved";

const {
  agents,
  agentScopes,
  channelMembers,
  workspaceAppAgents: given,
  workspaceAppBoundPlaces: places,
  workspaceAppMakesReach: makes,
} = schema;

/**
 * Whether an agent may come to read what this app was given: it works for the app or has its tools, it is in a channel
 * where the app posts, or the app makes files, pages or tasks, which agents read. A new way for an app's data to reach
 * an agent gets its line here.
 */
async function reachesAgents(db: Executor, { id, orgId }: Pick<AppRef, "id" | "orgId">): Promise<boolean> {
  const isThere = (agentId: typeof given.agentId | typeof agentScopes.agentId) =>
    and(eq(agents.id, agentId), eq(agents.orgId, orgId), isNull(agents.deletedAt));
  const ways = [
    db.select({ one: sql`1` }).from(given).innerJoin(agents, isThere(given.agentId)).where(eq(given.appId, id)),
    db
      .select({ one: sql`1` })
      .from(agentScopes)
      .innerJoin(agents, isThere(agentScopes.agentId))
      .where(and(eq(agentScopes.orgId, orgId), eq(agentScopes.connectionId, id))),
    db.select({ one: sql`1` }).from(makes).where(eq(makes.appId, id)),
    db
      .select({ one: sql`1` })
      .from(places)
      .innerJoin(channelMembers, and(eq(channelMembers.orgId, orgId), eq(channelMembers.channelId, places.channelId)))
      .where(and(eq(places.appId, id), postsThereSql, isNotNull(channelMembers.agentId))),
  ];
  const [found] = rowsOf<{ reaches: boolean }>(
    await db.execute(sql`select ${or(...ways.map((way) => sql`exists (${way})`))} as reaches`),
  );
  return found?.reaches === true;
}

/** Refuses (`ai.sharing`) what changes something of an app that has to do with agents. A test's app is the app itself. */
export async function requireAppSharing(db: Database, app: AppRef, userId: string): Promise<void> {
  if (!sharingAsked() || !(await reachesAgents(db, appItself(app)))) return;
  await requireAiSharing(db, userId);
}
