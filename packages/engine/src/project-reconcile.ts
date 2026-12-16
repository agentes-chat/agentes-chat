import { and, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
import {
  compareFields,
  enqueueProjectChange,
  type Mode,
  type ProjectContext,
  type ProjectProvider,
  previewProject,
} from "./project-sync";

const {
  projectIntegrations: configs,
  projectItemLinks: items,
  taskExternalLinks: links,
  projectSyncEvents: events,
  issues,
  issueCounters,
  issueProjects,
} = schema;
export interface SyncSelection {
  projectId: string;
  mode: Mode;
  preview?: string;
  number: number;
  destinations: string[];
  cursor?: string;
}
export interface TitleProvider extends ProjectProvider {
  setTitle?(
    ctx: ProjectContext,
    change: {
      resource: string;
      destination: string;
      expected: string;
      title: string;
      delivery: string;
      cursor?: string;
    },
  ): Promise<void>;
}
const digest = (s: unknown) => new Bun.CryptoHasher("sha256").update(JSON.stringify(s)).digest("hex");
export function projectPageDigest(items: unknown) {
  return digest(items);
}
const denied = () => {
  throw new Error("project.denied");
};

/** Apply one explicitly selected page. Never use task notes, comments or conversation text as provider inputs. */
export async function reconcileTitles(
  db: Database,
  provider: TitleProvider,
  ctx: ProjectContext,
  selection: SyncSelection,
) {
  const { orgId, actorId, remoteProject, connectionId } = ctx;
  const { projectId, mode, cursor } = selection;
  const scope = { orgId, provider: ctx.provider, connectionId };
  const bound = (t: typeof configs | typeof links | typeof events | typeof items) =>
    and(eq(t.orgId, orgId), eq(t.provider, ctx.provider), eq(t.connectionId, connectionId));
  const config = and(bound(configs), eq(configs.projectId, projectId));
  const settings = { actorId, number: selection.number, destinations: [...new Set(selection.destinations)].sort() };
  const page = await previewProject(provider, ctx, cursor);
  if (selection.preview !== undefined && selection.preview !== digest(page.items)) throw new Error("project.stale");
  if (mode === "two-way" && (!provider.setTitle || !(await provider.authorize(ctx, "write")))) return denied();
  const match = (row: typeof configs.$inferSelect | undefined) =>
    row &&
    row.remoteProject === remoteProject &&
    row.state === "active" &&
    row.mode === mode &&
    row.version === ctx.version &&
    row.cursor === (cursor ?? null) &&
    JSON.stringify((row.settings as typeof settings).destinations) === JSON.stringify(settings.destinations) &&
    (row.settings as typeof settings).actorId === actorId &&
    (row.settings as typeof settings).number === settings.number;
  const activeProject = and(
    eq(issueProjects.orgId, orgId),
    eq(issueProjects.id, projectId),
    isNull(issueProjects.archivedAt),
  );
  if (!(await db.select().from(issueProjects).where(activeProject))[0]) return denied();
  if (!cursor)
    await db
      .insert(configs)
      .values({ ...scope, remoteProject, projectId, mode, settings, state: "active" })
      .onConflictDoNothing();
  const current = async () => match((await db.select().from(configs).where(config))[0]);
  if (!(await current())) return denied();
  const result = { created: 0, updated: 0, published: 0, conflicts: 0, skipped: 0, next: page.next };
  for (const { id: resourceId, fields } of page.items) {
    const { title, destination, itemId } = fields;
    if (
      !title?.trim() ||
      title.length > 256 ||
      !itemId ||
      !destination ||
      !settings.destinations.includes(destination)
    ) {
      result.skipped++;
      continue;
    }
    if (!(await provider.authorize(ctx, "read")) || !(await current())) return denied();
    const link = and(bound(links), eq(links.resourceId, resourceId));
    const [prior] = await db.select().from(links).where(link);
    const taskWhere = and(
      eq(issues.orgId, orgId),
      eq(issues.projectId, projectId),
      eq(issues.restricted, false),
      isNull(issues.channelId),
      eq(issues.id, prior?.taskId ?? projectId),
    );
    const task = prior ? (await db.select().from(issues).where(taskWhere))[0] : null;
    if (prior && (!task || prior.destination !== destination || mode === "once")) {
      result.skipped++;
      continue;
    }
    const base = (prior?.base ?? {}) as { title?: string };
    const plan = compareFields(mode, { title: "both" }, base, { title: task?.title ?? title }, { title });
    const outgoing = plan.outbound.title;
    const delivery = digest([
      projectId,
      remoteProject,
      ctx.version,
      resourceId,
      prior?.revision,
      task?.updatedAt,
      title,
      task?.title,
    ]);
    const event = and(bound(events), eq(events.delivery, delivery));
    await enqueueProjectChange(db, ctx, delivery, resourceId, outgoing ? "local" : "remote");
    if (plan.conflicts.length) {
      await db.update(events).set({ checkpoint: "conflict" }).where(event);
      result.conflicts++;
      continue;
    }
    if (outgoing) {
      if (!provider.setTitle || !(await provider.authorize(ctx, "write")) || !(await current())) return denied();
      const [claim] = await db
        .update(events)
        .set({ checkpoint: "sending", attempts: sql`${events.attempts}+1`, retryAt: new Date(Date.now() + 60000) })
        .where(
          and(
            event,
            sql`(${events.checkpoint}='pending' or (${events.checkpoint}='sending' and ${events.retryAt}<=now()))`,
          ),
        )
        .returning();
      if (!claim) throw new Error("project.pending");
      const [fresh] = await db.select().from(issues).where(taskWhere);
      if (fresh?.title !== outgoing) return denied();
      await provider.setTitle(ctx, {
        resource: resourceId,
        destination,
        expected: title,
        title: outgoing,
        delivery,
        ...(cursor ? { cursor } : {}),
      });
    }
    if (!(await provider.authorize(ctx, "read"))) return denied();
    const resolved = outgoing ?? title;
    await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(configs).where(config).for("update");
      if (!match(locked) || !(await tx.select().from(issueProjects).where(activeProject).for("update"))[0])
        return denied();
      const [existing] = await tx.select().from(links).where(link).for("update");
      if (existing?.revision !== prior?.revision) throw new Error("project.stale");
      let taskId = prior?.taskId;
      if (!taskId) {
        const [counter] = await tx
          .insert(issueCounters)
          .values({ orgId, last: 1 })
          .onConflictDoUpdate({ target: issueCounters.orgId, set: { last: sql`${issueCounters.last}+1` } })
          .returning();
        if (!counter) throw new Error("project.counter");
        taskId = Bun.randomUUIDv7();
        await tx.insert(issues).values({
          orgId,
          projectId,
          id: taskId,
          number: counter.last,
          title,
          createdByType: "person",
          createdById: actorId,
        });
        await tx
          .insert(links)
          .values({ ...scope, resourceId, taskId, destination, base: { title }, revision: delivery });
        result.created++;
      } else {
        const [row] = await tx.select().from(issues).where(taskWhere).for("update");
        if (!row || row.title !== task?.title) throw new Error("project.stale");
        if (plan.inbound.title) {
          await tx.update(issues).set({ title, updatedAt: new Date() }).where(taskWhere);
          result.updated++;
        }
        if (outgoing) result.published++;
        if (base.title !== resolved)
          await tx
            .update(links)
            .set({ base: { title: resolved }, revision: delivery })
            .where(link);
      }
      await tx
        .insert(items)
        .values({ ...scope, remoteProject, itemId, resourceId, fields: { title: resolved } })
        .onConflictDoUpdate({
          target: [items.orgId, items.provider, items.connectionId, items.remoteProject, items.itemId],
          set: { fields: { title: resolved }, resourceId },
        });
      await tx.update(events).set({ checkpoint: "done", retryAt: null }).where(event);
    });
  }
  if (!(await provider.authorize(ctx, "read"))) return denied();
  await db.transaction(async (tx) => {
    if (!match((await tx.select().from(configs).where(config).for("update"))[0])) return denied();
    await tx
      .update(configs)
      .set({
        cursor: page.next ?? null,
        lastSuccess: new Date(),
        state: mode === "once" && !page.next ? "completed" : "active",
      })
      .where(config);
  });
  return result;
}
