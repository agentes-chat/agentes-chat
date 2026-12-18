import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  authenticateExternalAgent,
  authenticateIntegrationApp,
  createExternalAgent,
  createIntegrationApp,
  decideExternalApproval,
  postPersonMessage,
  recordWakes,
  reviseMessage,
  watchExternalReviews,
} from "../src";
import { APPROVAL_DECISION } from "../src/agent-hub/operation-store";
import { expireOperation, handleOperation } from "../src/agent-hub/operations";
import { claimApproval, finishApproval } from "../src/external-agents/approvals";
import { importForum } from "../src/integrations/forum";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});
/** `thread` makes the root the request replies in, once the channel is private and the agent a member. */
async function fixture(decision: "approve" | "allow" = "approve", thread?: () => Promise<string>) {
  f = await setup({ chatTools: true });
  const { db, pubsub, tools } = f;
  if (!tools) throw new Error("Missing gateway");
  const orgId = f.org.id,
    channelId = f.general.id,
    userId = f.owner.id;
  const made = await createExternalAgent(
    { db, keyWrappers: [f.keyWrapper], publicUrl: "https://chat.example.com" },
    userId,
    orgId,
    { name: "Case assistant", handle: "cases" },
  );
  const agentId = made.externalAgent.agent.id;
  const scope = { orgId, agentId };
  await db.insert(schema.channelMembers).values({ ...scope, channelId });
  await db.update(schema.channels).set({ visibility: "private" }).where(eq(schema.channels.id, channelId));
  const p = await authenticateExternalAgent(db, `Bearer ${made.token}`);
  if (!p) throw new Error("Missing principal");
  const threadId = thread ? await thread() : null;
  const { id: messageId, createdAt } = await postPersonMessage({ db, pubsub }, userId, orgId, channelId, {
    body: "@cases prepare a reply",
    ...(threadId ? { threadId } : {}),
  });
  const [wakeId] = await db.transaction((tx) =>
    recordWakes(tx, {
      ...scope,
      wakes: [{ messageId, channelId, threadRootId: threadId, reason: "mention" }],
      hop: 1,
      stretchId: null,
    }),
  );
  const [role] = await db.insert(schema.orgRoles).values({ orgId, name: "Reviewers" }).returning();
  if (!role || !wakeId) throw new Error("Missing fixture");
  const roleId = role.id;
  await db.insert(schema.organizationMemberRoles).values({ orgId, userId, roleId });
  await db.insert(schema.agentHubInstallations).values({ ...scope, enabled: true, policyVersion: 1, revision: 1 });
  const bindingId = crypto.randomUUID();
  await db.insert(schema.agentHubBindings).values({
    ...scope,
    id: bindingId,
    source: "agent",
    name: "cases.reply",
    title: "Reply",
    description: "Reply to the linked case",
    effect: "write",
    revision: 1,
    active: true,
    config: {},
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" }, to: { type: "string" } },
      required: ["text", "to"],
      additionalProperties: false,
    },
  });
  await db.insert(schema.agentHubRules).values({ ...scope, bindingId, roleId, decision, context: "any" });
  const key = { ...scope, operationId: crypto.randomUUID() };
  const input = {
    operation_id: key.operationId,
    wake_id: wakeId,
    message_id: messageId,
    binding_id: bindingId,
    revision: 1,
    tool: "cases.reply",
    arguments: { to: "case-1", text: "  Exact **reply**\nsecond line  " },
  };
  const deps = { db, pubsub, tools };
  const run = (action: Parameters<typeof handleOperation>[2], body: unknown = {}) =>
    handleOperation(deps, p, action, key.operationId, body);
  const create = (body: unknown = input) => run("create", body);
  const card = async () => {
    const [entry] = await db
      .select()
      .from(schema.externalApprovals)
      .where(eq(schema.externalApprovals.operationId, key.operationId));
    if (!entry) throw new Error("Missing approval");
    return entry;
  };
  const decide = async (decision: "approve" | "reject" = "approve", actor = userId) =>
    decideExternalApproval(deps, {
      orgId,
      channelId,
      userId: actor,
      messageId: (await card()).messageId,
      operation_id: key.operationId,
      decision,
    });
  return { db, p, run, create, card, decide, input, key, deps, roleId, channelId, createdAt };
}

test("private approval binds the requester, exact text and destination, with one claim and an idempotent receipt", async () => {
  const { db, p, run, create, card, decide, input, key, deps } = await fixture();
  expect(await create()).toMatchObject({ status: 202, body: { state: "pending_approval" } });
  expect((await create({ ...input, arguments: { text: input.arguments.text, to: "case-1" } })).status).toBe(202);
  expect(await db.select().from(schema.externalApprovals)).toHaveLength(1);
  const approval = await card();
  const [wear] = await watchExternalReviews(db, approval.orgId, approval.requesterId);
  expect(wear?.operation).toBe(approval.operationId);
  expect(await watchExternalReviews(db, approval.orgId, "another-user")).toEqual([]);
  await expect(
    decideExternalApproval(deps, {
      orgId: approval.orgId,
      userId: approval.requesterId,
      channelId: approval.channelId,
      messageId: approval.messageId,
      operation_id: approval.operationId,
      decision: "approve",
      revision: "stale",
    }),
  ).rejects.toThrow();
  const [message] = await db.select().from(schema.messages).where(eq(schema.messages.id, approval.messageId));
  if (!message) throw new Error("Missing card message");
  expect(JSON.parse((message.meta.approval as { preview: string }).preview)).toEqual({
    operation_id: input.operation_id,
    thread: input.message_id,
    source: "agent",
    arguments: input.arguments,
  });
  await expect(create({ ...input, arguments: { ...input.arguments, to: "case-2" } })).rejects.toThrow();
  await expect(create({ ...input, arguments: { ...input.arguments, text: "Changed" } })).rejects.toThrow();
  await expect(run("claim")).rejects.toThrow();
  await expect(decide("approve", "another-user")).rejects.toThrow();
  await decide();
  const decisions = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, APPROVAL_DECISION));
  expect(decisions).toHaveLength(1);
  expect(decisions[0]?.payload).toMatchObject({ operationId: key.operationId, state: "ready" });
  expect(await claimApproval(deps, p)).toEqual({ approval: null });
  await expect(run("execute")).rejects.toThrow();
  const claims = await Promise.allSettled([run("claim"), run("claim")]);
  const won = claims.filter((x) => x.status === "fulfilled");
  expect(won).toHaveLength(1);
  expect(won[0]?.value.body.approved_by).toBe(f.owner.id);
  const claim_id = won[0]?.value.body.claim_id;
  expect(claim_id).toBeString();
  expect((await run("get")).body).toEqual({ operation_id: key.operationId, state: "claimed" });
  await expect(finishApproval(deps, p, key.operationId, "completed")).rejects.toThrow();
  const receipt = { claim_id, status: "unknown", receipt_id: "receipt_1" };
  await expect(run("finish", { ...receipt, claim_id: crypto.randomUUID() })).rejects.toThrow();
  const result = await run("finish", receipt);
  expect(result.body.state).toBe("unknown");
  expect(await run("finish", receipt)).toEqual(result);
  await expect(run("finish", { ...receipt, status: "completed" })).rejects.toThrow();
  await expect(run("claim")).rejects.toThrow();
  const [record] = await db.select().from(schema.agentHubOperations);
  expect(record?.payload).toBeNull();
  expect(JSON.stringify(await db.select().from(schema.auditLog))).not.toContain("Exact **reply**");
});

test.each([false, true])(
  "editing expires the preview and only a fresh request can be approved (approved: %s)",
  async (approved) => {
    const { db, p, run, create, card, decide, input, key, deps, channelId, createdAt } = await fixture();
    await create();
    if (approved) await decide();
    const { orgId, agentId } = key;
    const body = "@cases amend the reply";
    await reviseMessage(f, f.owner.id, orgId, input.message_id, {
      body,
      version: createdAt,
      attachments: [],
      notify: true,
    });
    expect((await card()).status).toBe("expired");
    expect((await run("get")).body.state).toBe("expired");
    await expect(run("claim")).rejects.toThrow();
    await expect(decide()).rejects.toThrow();

    const operationId = crypto.randomUUID();
    const propose = (args: unknown) => handleOperation(deps, p, "create", operationId, args);
    await expect(propose({ ...input, operation_id: operationId })).rejects.toThrow();
    const { id: messageId } = await postPersonMessage(deps, f.owner.id, orgId, channelId, { body });
    const [wakeId] = await db.transaction((tx) =>
      recordWakes(tx, {
        orgId,
        agentId,
        wakes: [{ messageId, channelId, threadRootId: null, reason: "mention" }],
        hop: 1,
        stretchId: null,
      }),
    );
    const updated = {
      ...input,
      operation_id: operationId,
      message_id: messageId,
      wake_id: wakeId,
      arguments: { ...input.arguments, text: "revised action" },
    };
    for (const response of await Promise.all([propose(updated), propose(updated)]))
      expect(response.body.state).toBe("pending_approval");
    const cards = await db
      .select()
      .from(schema.externalApprovals)
      .where(eq(schema.externalApprovals.operationId, operationId));
    expect(cards).toHaveLength(1);
    if (!cards[0]) throw new Error("Missing revised preview");
    const [preview] = await db.select().from(schema.messages).where(eq(schema.messages.id, cards[0].messageId));
    if (!preview) throw new Error("Missing preview message");
    expect(JSON.parse((preview.meta.approval as { preview: string }).preview).arguments).toEqual(updated.arguments);
    await decideExternalApproval(deps, {
      orgId,
      channelId,
      userId: f.owner.id,
      messageId: cards[0].messageId,
      operation_id: operationId,
      decision: "approve",
    });
    const claim = () => handleOperation(deps, p, "claim", operationId, {});
    const claims = await Promise.allSettled([claim(), claim()]);
    expect(claims.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  },
);

test("a role revoked after approval cannot execute", async () => {
  const { db, run, create, decide, roleId } = await fixture();
  await create();
  await decide();
  await db
    .delete(schema.organizationMemberRoles)
    .where(and(eq(schema.organizationMemberRoles.roleId, roleId), eq(schema.organizationMemberRoles.orgId, f.org.id)));
  await expect(run("claim")).rejects.toThrow();
  expect((await run("get")).body.state).toBe("denied");
});
test("cancel and expiry stop execution and erase retained arguments", async () => {
  const { db, run, create, decide, input, deps, key } = await fixture();
  await create();
  await decide("reject");
  expect((await run("get")).body.state).toBe("cancelled");
  await expect(run("claim")).rejects.toThrow();
  const operationId = crypto.randomUUID();
  await create({ ...input, operation_id: operationId });
  const expiresAt = new Date(Date.now() - 5000);
  await db
    .update(schema.agentHubOperations)
    .set({ expiresAt })
    .where(eq(schema.agentHubOperations.operationId, operationId));
  await db
    .update(schema.externalApprovals)
    .set({ expiresAt })
    .where(eq(schema.externalApprovals.operationId, operationId));
  await expireOperation(deps, { ...key, operationId });
  await expireOperation(deps, { ...key, operationId });
  expect((await db.select().from(schema.agentHubOperations)).map((r) => [r.state, r.payload]).sort()).toEqual([
    ["cancelled", null],
    ["expired", null],
  ]);
});
test("rejects invalid schema, forged request context, public previews and changed revisions", async () => {
  const { db, create, input, channelId } = await fixture();
  for (const change of [
    { wake_id: crypto.randomUUID() },
    { message_id: crypto.randomUUID() },
    { role_ids: [crypto.randomUUID()] },
    { arguments: { text: 2 } },
    { revision: 2 },
    { tool: "other" },
  ])
    await expect(create({ ...input, ...change })).rejects.toThrow();
  await db.update(schema.channels).set({ visibility: "public" }).where(eq(schema.channels.id, channelId));
  expect((await create()).body.state).toBe("denied");
  expect(await db.select().from(schema.externalApprovals)).toHaveLength(0);
});
test("an allowed operation still checks version before claim", async () => {
  const { db, create, run } = await fixture("allow");
  expect((await create()).body.state).toBe("ready");
  await db.update(schema.agentHubInstallations).set({ policyVersion: 2 });
  await expect(run("claim")).rejects.toThrow();
});

test("workspace operations stay inside the gateway even if the connector outcome is unknown", async () => {
  const { db, create, run, deps } = await fixture("allow");
  await db.update(schema.agentHubBindings).set({
    source: "workspace",
    effect: "read",
    config: { connectionId: crypto.randomUUID(), name: "cases.reply", revisionHash: "v1", requiresApproval: false },
  });
  let count = 0;
  deps.tools.workspace.execute = async (_db, request) => {
    count++;
    expect(request.arguments.to).toBe("case-1");
    return { status: "unknown", receipt_id: "provider_1" };
  };
  expect((await create()).body.state).toBe("ready");
  await expect(run("claim")).rejects.toThrow();
  expect((await run("execute")).body).toMatchObject({ state: "unknown", receipt_id: "provider_1" });
  await expect(run("execute")).rejects.toThrow();
  expect(count).toBe(1);
});
test("a newer policy invalidates the pending decision itself", async () => {
  const { db, create, decide } = await fixture();
  await create();
  await db.update(schema.agentHubInstallations).set({ policyVersion: 2 });
  await expect(decide()).rejects.toThrow();
  expect(await db.select().from(schema.outbox).where(eq(schema.outbox.kind, APPROVAL_DECISION))).toHaveLength(0);
});

/** A case an integration mirrors into the forum (ADR 0295), re-imported once the source changed it. */
async function mirroredCase() {
  const { db, pubsub } = f;
  await db.update(schema.channels).set({ layout: "forum" }).where(eq(schema.channels.id, f.general.id));
  const made = await createIntegrationApp(
    { db, keyWrappers: [f.keyWrapper], resolveHost: async () => ["93.184.215.14"] },
    f.owner.id,
    f.org.id,
    { name: "Case mirror", color: "teal", channels: [{ channelId: f.general.id, canPost: true }] },
  );
  const app = await authenticateIntegrationApp(db, `Bearer ${made.token}`);
  if (!app) throw new Error("Missing app");
  const deps = { db, pubsub, rateLimiter: createMemoryRateLimiter() };
  const source = {
    title: "Case 1",
    content: "The customer cannot sign in",
    tags: ["support"],
    priority: "normal" as const,
    status: "open" as const,
    external_url: "https://cases.example.com/1",
  };
  const { post_id } = await importForum(deps, app, f.general.id, "case-1", source);
  await importForum(deps, app, f.general.id, "case-1", { ...source, content: "The customer still cannot sign in" });
  const [root] = await db.select().from(schema.messages).where(eq(schema.messages.id, post_id));
  expect(root).toMatchObject({ body: "The customer still cannot sign in", editedAt: null });
  return post_id;
}
const editedAt = (id: string) =>
  f.db.update(schema.messages).set({ editedAt: new Date() }).where(eq(schema.messages.id, id));

test("a mirrored case re-imported by its integration still runs managed operations in its thread", async () => {
  let root = "";
  const { create, input } = await fixture("allow", async () => (root = await mirroredCase()));
  expect((await create()).body.state).toBe("ready");
  // A root an older build marked edited on re-import: the source's record, not words a person changed.
  await editedAt(root);
  expect((await create({ ...input, operation_id: crypto.randomUUID() })).body.state).toBe("ready");
});
test("an edited request is refused even in a mirrored case", async () => {
  const { create, input } = await fixture("allow", mirroredCase);
  await editedAt(input.message_id);
  await expect(create()).rejects.toThrow();
});
test("an edited root a person wrote is still refused", async () => {
  let root = "";
  const { create } = await fixture("allow", async () => {
    const posted = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "The customer cannot sign in",
    });
    root = posted.id;
    return root;
  });
  await editedAt(root);
  await expect(create()).rejects.toThrow();
});
test("migration 0472 clears re-import edits on integration forum roots only", async () => {
  let root = "";
  const { db, input } = await fixture("allow", async () => (root = await mirroredCase()));
  const [reply] = await db
    .insert(schema.messages)
    .values({
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: root,
      authorType: "app",
      origin: "integration",
      body: "Reply",
    })
    .returning();
  if (!reply) throw new Error("Missing reply");
  for (const id of [root, input.message_id, reply.id]) await editedAt(id);
  const migration = new URL("../../db/migrations/0472_integration_reimports_not_edits.sql", import.meta.url);
  await db.execute(sql.raw(readFileSync(migration, "utf8")));
  const rows = await db.select().from(schema.messages);
  const edited = (id: string) => rows.find((r) => r.id === id)?.editedAt ?? null;
  expect(edited(root)).toBeNull();
  expect(edited(input.message_id)).not.toBeNull();
  expect(edited(reply.id)).not.toBeNull();
  expect(rows.find((r) => r.id === root)?.body).toBe("The customer still cannot sign in");
});

async function reviewedOperation() {
  const ctx = await fixture();
  const { db, roleId, channelId, key, create, card, decide } = ctx;
  const orgId = key.orgId;
  const reviewer = await addMember(db, orgId, "member", "Reviewer");
  const member = { orgId, userId: reviewer.id };
  await db.update(schema.agentHubRules).set({ approverRoleId: roleId }).where(eq(schema.agentHubRules.orgId, orgId));
  expect((await create()).body.state).toBe("pending_approval");
  expect((await card()).approverRoleId).toBe(roleId);
  await expect(decide()).rejects.toThrow();
  await db.insert(schema.channelMembers).values({ ...member, channelId });
  await expect(decide("approve", reviewer.id)).rejects.toThrow();
  await db.insert(schema.organizationMemberRoles).values({ ...member, roleId });
  await decide("approve", reviewer.id);
  expect((await card()).decidedBy).toBe(reviewer.id);
  return { ...ctx, reviewer };
}
test("role approval requires a different member and records the actual reviewer", async () => {
  const { run, reviewer, decide } = await reviewedOperation();
  await expect(decide("approve", reviewer.id)).rejects.toThrow();
  expect((await run("claim")).body.approved_by).toBe(reviewer.id);
});
test("claim rechecks reviewer role independently of the requester", async () => {
  const { db, run, reviewer } = await reviewedOperation();
  await db.delete(schema.organizationMemberRoles).where(eq(schema.organizationMemberRoles.userId, reviewer.id));
  await expect(run("claim")).rejects.toThrow();
});

test("a role reviewer cannot substitute for a workspace connector owner", async () => {
  const { db, create, roleId } = await fixture();
  await db
    .update(schema.agentHubBindings)
    .set({ source: "workspace", effect: "write", config: { requiresApproval: true } });
  await db.update(schema.agentHubRules).set({ approverRoleId: roleId });
  expect((await create()).body.state).toBe("denied");
  expect(await db.select().from(schema.externalApprovals)).toHaveLength(0);
});
