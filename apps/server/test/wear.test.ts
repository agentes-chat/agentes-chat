import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { notify } from "@agenteschat/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp } from "./harness";

test("Wear grants are single-use, limited, independent and bound to a live session", async () => {
  const t = await createTestServer();
  try {
    const phone = browser(t),
      watch = browser(t);
    await signUp(phone, "wear@example.com");
    const first = await seedOrg(phone);
    const second = await seedOrg(phone);
    const other = await joinByInvitation(t, phone, first.orgId, "other@example.com");
    const restricted = await seedOrg(other);
    const post = (path: string, json: unknown = {}, token = "") =>
      watch(`/api/app/${path}`, { method: "POST", json, headers: { "X-Wear-Grant": token } });
    const pair = async () => {
      const r = await phone("/api/app/wear/link", { method: "POST", json: {} });
      expect(r.status).toBe(200);
      const link = await r.json();
      const exchange = await post("wear/exchange", link);
      expect(exchange.status).toBe(200);
      expect((await post("wear/exchange", link)).status).toBe(401);
      return ((await exchange.json()) as { token: string }).token;
    };
    const one = await pair(),
      two = await pair();
    const read = (token: string, path = "watch") => watch(`/api/app/${path}`, { headers: { "X-Wear-Grant": token } });
    expect((await read(one)).status).toBe(200);
    expect((await read(one, `watch/chats/${second.orgId}/${second.channelId}`)).status).toBe(200);
    expect((await read(one, `watch/chats/${restricted.orgId}/${restricted.channelId}`)).ok).toBe(false);
    expect((await post("wear/push", { token: "a".repeat(100) }, one)).status).toBe(200);
    const [owner] = await t.db.select().from(schema.users).where(eq(schema.users.email, "wear@example.com"));
    if (!owner) throw new Error("Missing fixture owner");
    const [approval] = await t.db
      .insert(schema.approvals)
      .values({
        orgId: first.orgId,
        agentId: first.agentId,
        channelId: first.channelId,
        threadRootId: crypto.randomUUID(),
        toolUseId: "fixture",
        tool: "github_merge_pull_request",
        scope: "github:pr.merge",
        params: { owner: "sample", repo: "demo", pull_number: 42 },
        actionHash: "test",
        title: "Merge 42",
        ownerUserId: owner.id,
        expiresAt: new Date(Date.now() + 60000),
      })
      .returning();
    if (!approval) throw new Error("fixture");
    const [notice] = await notify(
      { db: t.db, pubsub: t.adapters.pubsub },
      {
        orgId: first.orgId,
        userIds: [owner.id],
        kind: "approval",
        groupKey: `approval:${approval.id}`,
        waiting: true,
        actor: { type: "agent", id: first.agentId },
        source: { channelId: first.channelId, approvalId: approval.id },
        latest: { title: "Private title" },
      },
    );
    await t.drain();
    expect(t.push.sent.filter((m) => m.to === "a".repeat(100))).toEqual([
      expect.objectContaining({ title: "", body: "", data: { orgId: first.orgId, notificationId: notice?.id } }),
    ]);
    expect((await post(`organizations/${first.orgId}/notifications/${notice?.id}/read`, { read: true }, one)).ok).toBe(
      true,
    );
    const path = `wear/review/${first.orgId}/${approval.id}`;
    await t.db
      .update(schema.approvals)
      .set({ params: { ...approval.params, extra: "unreviewed" } })
      .where(eq(schema.approvals.id, approval.id));
    expect((await read(one, path)).status).toBe(422);
    await t.db.update(schema.approvals).set({ params: approval.params }).where(eq(schema.approvals.id, approval.id));
    const preview = await read(one, path);
    expect(preview.status).toBe(200);
    const { revision } = (await preview.json()) as { revision: string };
    await t.db.update(schema.approvals).set({ title: "Updated" }).where(eq(schema.approvals.id, approval.id));
    expect((await post(path, { revision, decision: "approve" }, one)).status).toBe(409);
    const updated = (await (await read(one, path)).json()) as { revision: string };
    const decide = () => post(path, { revision: updated.revision, decision: "refuse" }, one);
    expect((await Promise.all([decide(), decide()])).map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await read(one, "me")).status).toBe(403);
    expect((await read(one, `watch/chats/${first.orgId}/${first.channelId}`)).status).toBe(200);
    expect((await read(one, `watch/chats/${crypto.randomUUID()}/${first.channelId}`)).ok).toBe(false);
    expect((await post("wear/unlink", {}, one)).status).toBe(200);
    expect((await read(one)).status).toBe(401);
    expect((await read(two)).status).toBe(200);
    await phone("/api/app/wear/revoke", { method: "POST", json: {} });
    expect((await read(two)).status).toBe(401);
    const three = await pair();
    await t.db
      .update(schema.sessions)
      .set({ expiresAt: new Date(0) })
      .where(eq(schema.sessions.userId, owner.id));
    expect((await read(three)).status).toBe(401);
  } finally {
    await t.close();
  }
}, 60000);
