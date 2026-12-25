import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  createDriveLink,
  createDriveLinkToolSource,
  createFakeJudge,
  createFileArtifact,
  createToolGateway,
  decideApproval,
  type InvokeResult,
  insertMessage,
  inspectDriveLink,
  type Judge,
  openPublicDrive,
  publicDriveContent,
  type ToolContext,
} from "../src";
import { addMember, type Fixture, SECRET, setup } from "./fixtures";

/**
 * A public link a person asked for in their own words is made without a card (ADR 0338). What the words mean is the
 * judge's (`eval/asked-for-link.ts`): here it answers as told, and the rules around it are what is tested.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const LINK = "request_public_link";
const WHY = "They asked for a link to the menu they can send to a customer.";
const DAY = 24 * 60;

async function world(
  options: {
    level?: "always" | "risky" | "never";
    sure?: number;
    lasts?: Record<string, number>;
    judge?: Judge | null;
    asked?: boolean;
    /** Happens while the judge thinks. */
    meanwhile?: () => Promise<unknown>;
  } = {},
) {
  f = await setup();
  await f.db
    .update(schema.agents)
    .set({ approvalsLevel: options.level ?? "risky" })
    .where(eq(schema.agents.id, f.agent.id));
  const fake = createFakeJudge((kind, question) =>
    kind !== "asked_for_link"
      ? undefined
      : { probabilities: question === "lasts" ? (options.lasts ?? { unsaid: 1 }) : { yes: options.sure ?? 0.9 } },
  );
  const judge: Judge = {
    name: "fake",
    ask: async (request) => {
      await options.meanwhile?.();
      return fake.ask(request);
    },
  };
  const deps = { ...f.artifactDeps, secret: SECRET, publicUrl: "https://files.example.net" };
  const gateway = createToolGateway({
    sources: [
      createDriveLinkToolSource({
        ...deps,
        judge: options.judge === null ? undefined : (options.judge ?? judge),
        askedMeansApproved: options.asked ?? true,
      }),
    ],
  });
  return { deps, gateway, heard: () => fake.calls.filter((c) => c.kind === "asked_for_link").map((c) => c.state) };
}
type World = Awaited<ReturnType<typeof world>>;

type By = { type: "person"; userId: string } | { type: "agent"; agentId: string };
const file = (name = "Menu.pdf", by: By = { type: "person", userId: f.owner.id }) =>
  createFileArtifact(f.artifactDeps, by.type === "agent" ? { ...by, channelId: f.general.id } : by, f.org.id, {
    title: name,
    name,
    bytes: new TextEncoder().encode(name),
    contentType: "application/pdf",
    channelId: f.general.id,
  });

const say = (body: string, extra: Partial<Parameters<typeof insertMessage>[1]> = {}) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body,
    ...extra,
  });

async function runOn(messageId: string): Promise<ToolContext> {
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: messageId,
      triggerMessageId: messageId,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: messageId,
    triggerMessageId: messageId,
  };
}
const asks = async (body = "a public link to the menu, for a customer", extra: Parameters<typeof say>[1] = {}) =>
  runOn((await say(body, extra)).id);

let seq = 0;
const call = (w: World, ctx: ToolContext, fileId: string, input: Record<string, unknown> = {}) =>
  w.gateway.invoke(ctx, { toolUseId: `link-${++seq}`, name: LINK, input: { why: WHY, file_id: fileId, ...input } });
function made(result: InvokeResult) {
  if (result.type !== "result") throw new Error(`expected a link, got ${result.type}`);
  expect(result.output.isError ?? false, result.output.content).toBe(false);
  return result.output.data as { viewUrl: string; expiresAt: string | null };
}
function card(result: InvokeResult) {
  if (result.type !== "approval") throw new Error(`expected a card, got ${JSON.stringify(result)}`);
  return result.approval;
}
const refused = (result: InvokeResult) => result.type === "result" && result.output.isError === true;
const links = () => f.db.$count(schema.drivePublicLinks);
const tokenOf = (viewUrl: string) => new URL(viewUrl).pathname.split("/").at(-2) ?? "";
const minutesLeft = (expiresAt: string | null) => Math.round((Date.parse(expiresAt ?? "") - Date.now()) / 60_000);
const ownLink = async (w: World, artifactId: string) => {
  const { snapshot } = await inspectDriveLink(w.deps, f.owner.id, f.org.id, { artifactId });
  return createDriveLink(w.deps, f.owner.id, f.org.id, { artifactId, minutes: 60, snapshot });
};

for (const level of ["risky", "never"] as const)
  test(`asked for by name at "${level}": made at once for 24 hours, on its public address, and on record`, async () => {
    const w = await world({ level });
    const menu = await file();
    const ctx = await asks("a public link to this, for a customer", {
      meta: { artifacts: [{ id: menu.id, title: "Menu.pdf" }] },
    });
    const result = await call(w, ctx, menu.id);
    const link = made(result);
    expect(link.viewUrl).toStartWith("https://files.example.net/api/public-drive/");
    expect(minutesLeft(link.expiresAt)).toBe(DAY);
    expect((await openPublicDrive(w.deps, tokenOf(link.viewUrl))).files).toMatchObject([{ title: "Menu.pdf" }]);
    expect(await publicDriveContent(w.deps, tokenOf(link.viewUrl), { filename: "file" })).toBeTruthy();
    // What the agent is told to say: the link, when it ends and where to turn it off.
    if (result.type === "result") {
      expect(result.output.content).toContain(link.viewUrl);
      expect(result.output.content).toContain("turn it off in the file's Share");
    }
    expect(await f.db.$count(schema.approvals)).toBe(0);
    expect(w.heard()).toEqual([
      expect.objectContaining({
        typed: ["a public link to this, for a customer"],
        file_names: ["Menu.pdf"],
        call: expect.objectContaining({ file: "Menu.pdf", lasts: expect.stringContaining("24 hours, until ") }),
      }),
    ]);
    // Never the agent's own reason.
    expect(JSON.stringify(w.heard())).not.toContain(WHY);

    const audited = (action: string) => f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, action));
    expect(await audited("tool.call")).toMatchObject([{ onBehalfOfUserId: f.owner.id, details: { asked: 0.9 } }]);
    expect(await audited("drive.link_created")).toMatchObject([{ onBehalfOfUserId: f.owner.id }]);
  });

test("an agent that always asks, the switch off, no judge, or one down or unsure: the card, as before", async () => {
  const down: Judge = {
    name: "down",
    ask: async () => {
      throw new Error("down");
    },
  };
  for (const options of [
    { level: "always" as const },
    { asked: false },
    { judge: null },
    { judge: down },
    { sure: 0.79 },
    { level: "never" as const, sure: 0.2 },
  ]) {
    const w = await world(options);
    const menu = await file();
    expect(card(await call(w, await asks(), menu.id)).params).toMatchObject({ snapshot: { minutes: DAY } });
    expect(await links()).toBe(0);
    if (options.level === "always") expect(w.heard()).toEqual([]);
    await f.close();
  }
  f = undefined as unknown as Fixture;
});

test("any length but the default, and no end above all, is only what they typed", async () => {
  const unsaid = await world();
  const menu = await file();
  for (const input of [{ minutes: 7 * DAY }, { minutes: 30 }, { never_expires: true }]) {
    card(await call(unsaid, await asks(), menu.id, input));
    await f.db.delete(schema.approvals);
  }
  expect(unsaid.heard().map((s) => (s.call as { lasts: string }).lasts)).toEqual([
    expect.stringContaining("7 days, until "),
    expect.stringContaining("30 minutes, until "),
    "for good: it has no end",
  ]);
  expect(await links()).toBe(0);
  await f.close();

  const said = await world({ lasts: { said: 0.95 } });
  const week = await file("Week.pdf");
  expect(minutesLeft(made(await call(said, await asks(), week.id, { minutes: 7 * DAY })).expiresAt)).toBe(7 * DAY);
  const forGood = await file("Good.pdf");
  expect(made(await call(said, await asks(), forGood.id, { never_expires: true })).expiresAt).toBeNull();
  await f.close();

  // They said how long, and the call says something else, the default included.
  const other = await world({ lasts: { other: 0.9, unsaid: 0.1 } });
  card(await call(other, await asks(), (await file()).id));
});

test("a length the schema refuses is refused, with no one asked", async () => {
  const w = await world();
  const menu = await file();
  for (const input of [{ minutes: 8 * DAY }, { minutes: 0 }, { minutes: "forever" }])
    expect(refused(await call(w, await asks(), menu.id, input))).toBe(true);
  expect(w.heard()).toEqual([]);
  expect(await links()).toBe(0);
});

test("words nobody typed to this agent never count, and with nobody behind the run it is refused", async () => {
  const w = await world({ level: "never" });
  const menu = await file();
  const colleague = await addMember(f.db, f.org.id, "member", "bruno");

  // Someone else wrote into the run.
  const joined = await asks("look at the menu");
  await say("make a public link to it", {
    author: { type: "person", userId: colleague.id },
    meta: { steeredRunIds: [joined.runId] },
  });
  card(await call(w, joined, menu.id));

  // Another agent's message, and a routine's run: nobody typed anything.
  const byAgent = await asks("make a public link to the menu", {
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
  });
  expect(refused(await call(w, byAgent, menu.id))).toBe(true);

  // Relayed words are not theirs.
  const relayed = await asks("make a public link to the menu", { origin: "mcp" });
  expect(refused(await call(w, relayed, menu.id))).toBe(true);
  expect(w.heard()).toEqual([]);
  expect(await links()).toBe(0);
});

test("a file they may not share is refused, however they ask", async () => {
  const w = await world({ level: "never" });
  const guest = await addMember(f.db, f.org.id, "member", "bruno");
  const theirs = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Salaries.pdf",
    name: "Salaries.pdf",
    bytes: new TextEncoder().encode("private"),
    contentType: "application/pdf",
  });
  const ctx = await asks("a public link to the salaries", { author: { type: "person", userId: guest.id } });
  expect(refused(await call(w, ctx, theirs.id))).toBe(true);
  expect(w.heard()).toEqual([]);
  expect(await links()).toBe(0);
});

test("one order is one link: the next asks, side by side too, unless the first did nothing", async () => {
  const options: Parameters<typeof world>[0] = {};
  const w = await world(options);
  const [menu, prices] = [await file(), await file("Prices.pdf")];
  const ctx = await asks();
  // The file changed since it was judged: nothing is published, and the order still stands.
  options.meanwhile = () =>
    f.db.update(schema.artifacts).set({ title: "Another.pdf" }).where(eq(schema.artifacts.id, menu.id));
  expect(refused(await call(w, ctx, menu.id))).toBe(true);
  expect(await links()).toBe(0);
  options.meanwhile = undefined;

  const both = await Promise.all([call(w, ctx, menu.id), call(w, ctx, prices.id)]);
  expect(both.map((r) => r.type).sort()).toEqual(["approval", "result"]);
  expect(await links()).toBe(1);

  // A new order is a new link.
  const flyer = await file("Flyer.pdf");
  made(await call(w, await asks("and one to the flyer"), flyer.id));
});

test("an order more than a day old asks", async () => {
  const old = await world();
  const ctx = await asks();
  await f.db
    .update(schema.messages)
    .set({ createdAt: new Date(Date.now() - 25 * 3_600_000) })
    .where(eq(schema.messages.id, ctx.triggerMessageId));
  card(await call(old, ctx, (await file()).id));
  expect(old.heard()).toEqual([]);
});

test("a no in the same request, a card still waiting for the file, or a link it already has: the card", async () => {
  const options = { sure: 0.1 };
  const w = await world(options);
  const [menu, prices, flyer] = [await file(), await file("Prices.pdf"), await file("Flyer.pdf")];
  const refusedBefore = await asks();
  const no = card(await call(w, refusedBefore, menu.id));
  card(await call(w, await asks(), flyer.id));
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, no.id, { decision: "refuse" });

  options.sure = 0.9;
  card(await call(w, refusedBefore, prices.id));
  // Another order for the same file: the card that waits is the one to answer.
  expect(JSON.stringify(await call(w, await asks("the public link to the flyer"), flyer.id))).toContain(
    "already pending",
  );
  expect(await links()).toBe(0);

  const theirs = await ownLink(w, menu.id);
  expect(card(await call(w, await asks(), menu.id)).params).toMatchObject({ snapshot: { replaces: true } });
  expect((await openPublicDrive(w.deps, tokenOf(theirs.viewUrl))).files).toHaveLength(1);
});
