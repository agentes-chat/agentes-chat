import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { reconcileTitles, type TitleProvider } from "../src/project-reconcile";
import { setup } from "./fixtures";

for (const mode of ["once", "inbound", "two-way"] as const)
  test("project title delivery: " + mode, async () => {
    const f = await setup();
    try {
      const { db } = f;
      const ctx = {
        orgId: f.org.id,
        actorId: f.owner.id,
        provider: "sample",
        connectionId: "c",
        version: 1,
        remoteProject: "p",
      };
      const projectId = Bun.randomUUIDv7();
      await db.insert(schema.issueProjects).values({ orgId: f.org.id, id: projectId, name: "Demo" });
      const selection = { projectId, number: 4, mode, destinations: ["d"] };
      let title = "initial",
        writes = 0,
        active = true,
        offline = false;
      const provider: TitleProvider = {
        id: "sample",
        capabilities: { destination: true, webhooks: false, drafts: false, comments: false },
        authorize: async () => active,
        items: async () => {
          const row = { id: "i", fields: { destination: "d", title, itemId: "item" } };
          return { items: [row, row] };
        },
        setTitle: async (_, change) => {
          expect(change.expected).toBe(title);
          writes++;
          if (offline) throw Error("network");
          title = change.title;
        },
      };
      const apply = () => reconcileTitles(db, provider, ctx, selection);
      await expect(reconcileTitles(db, provider, ctx, { ...selection, preview: "stale" })).rejects.toThrow(
        "project.stale",
      );
      expect(await db.select().from(schema.projectIntegrations)).toHaveLength(0);
      expect((await apply()).created).toBe(1);
      const task = async () => (await db.select().from(schema.issues).where(eq(schema.issues.projectId, projectId)))[0];
      const id = (await task())?.id;
      if (!id) throw Error("missing task");
      const change = async (title: string) =>
        db.update(schema.issues).set({ title, updatedAt: new Date() }).where(eq(schema.issues.id, id));
      title = "remote";
      if (mode === "once") {
        await expect(apply()).rejects.toThrow("project.denied");
        expect((await task())?.title).toBe("initial");
        return;
      }
      expect((await apply()).updated).toBe(1);
      expect((await apply()).created).toBe(0);
      expect((await task())?.title).toBe("remote");
      await change("local");
      if (mode === "inbound") {
        expect((await apply()).updated).toBe(1);
        expect(writes).toBe(0);
        return;
      }
      offline = true;
      await expect(apply()).rejects.toThrow("network");
      offline = false;
      await expect(apply()).rejects.toThrow("project.pending");
      await db
        .update(schema.projectSyncEvents)
        .set({ retryAt: new Date(0) })
        .where(eq(schema.projectSyncEvents.checkpoint, "sending"));
      expect((await apply()).published).toBe(1);
      expect(title).toBe("local");
      expect(writes).toBe(2);
      await change("different");
      title = "another";
      expect((await apply()).conflicts).toBe(1);
      expect((await task())?.title).toBe("different");
      expect(title).toBe("another");
      await db.update(schema.issues).set({ restricted: true }).where(eq(schema.issues.id, id));
      expect((await apply()).skipped).toBe(1);
      expect(writes).toBe(2);
      active = false;
      await expect(apply()).rejects.toThrow("project.denied");
    } finally {
      await f.close();
    }
  });
