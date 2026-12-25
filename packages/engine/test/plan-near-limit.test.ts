import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PlanUsage, PlanWindow, RunnerAccountInfo } from "@agenteschat/adapters";
import { and, eq, isNull, schema } from "@agenteschat/db";
import { storeOwnUsage, syncMachineAccounts } from "../src/machine-accounts";
import { noticeCategoryOf } from "../src/notice-prefs";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** Who connected a plan hears once that its weekly or monthly limit is almost full, before work waits on it. */

let f: Fixture;
beforeEach(async () => {
  f = await setup();
});
afterEach(() => f.close());

const FIRST = "0193eeee-0000-4000-8000-000000000001";
const SECOND = "0193eeee-0000-4000-8000-000000000002";
const DAY = 86_400_000;
/** At midnight UTC: a second before it is another day. */
const FRIDAY = Math.floor(Date.now() / DAY) * DAY + 3 * DAY;
const window = (usedPercent: number, kind: PlanWindow["kind"] = "seven_day", resets = FRIDAY): PlanWindow => ({
  kind,
  usedPercent,
  resetsAt: new Date(resets).toISOString(),
});
const reading = (...windows: PlanWindow[]): PlanUsage => ({ windows, source: "turn", at: new Date().toISOString() });
const account = (usage: PlanUsage, id = FIRST, email = "ana@example.com"): RunnerAccountInfo => ({
  id,
  kind: "claude_code",
  loggedIn: true,
  email,
  plan: "max",
  usage,
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const pair = async (userId = f.owner.id, name = "Box") =>
  (await pairMachine(deps(), userId, f.org.id, { name })).machineId;
const sync = (machineId: string, ...accounts: RunnerAccountInfo[]) =>
  syncMachineAccounts(deps(), f.org.id, machineId, accounts);

const rows = () => f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "plan_near_limit"));
const open = () =>
  f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.kind, "plan_near_limit"), isNull(schema.notifications.doneAt)));

test("89% says nothing, 90% tells who connected it once, and more use or a reset a second off says no more", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(89))));
  expect(await rows()).toHaveLength(0);
  await sync(machineId, account(reading(window(90))));
  const [row] = await open();
  expect(row).toMatchObject({
    userId: f.owner.id,
    waiting: false,
    actors: [],
    source: { machineId, accountId: FIRST },
    latest: {
      plan: "ana@example.com · Max",
      provider: "claude_code",
      percent: 90,
      window: "seven_day",
      resetsAt: new Date(FRIDAY).toISOString(),
    },
  });
  for (const w of [window(95), window(96, "seven_day", FRIDAY + 1000), window(100, "seven_day", FRIDAY - 1000)])
    await sync(machineId, account(reading(w)));
  expect(await rows()).toHaveLength(1);
  // It is for the inbox alone: no device rings.
  expect(noticeCategoryOf("plan_near_limit", false)).toBeNull();
  const pushes = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
  expect(pushes).toHaveLength(0);
});

test("the row is done once the limit renews, and the next period tells again", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(92))));
  expect(await open()).toHaveLength(1);
  await sync(machineId, account(reading(window(3, "seven_day", FRIDAY + 7 * DAY))));
  expect(await open()).toHaveLength(0);
  await sync(machineId, account(reading(window(91, "seven_day", FRIDAY + 7 * DAY))));
  expect(await rows()).toHaveLength(2);
  expect(await open()).toHaveLength(1);
});

test("five hours never, a month as a week, and each closes alone", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(99, "five_hour", Date.now() + 3600_000))));
  expect(await rows()).toHaveLength(0);
  await sync(machineId, account(reading(window(93), window(94, "monthly", FRIDAY + 9 * DAY))));
  expect((await open()).map((r) => r.latest.window).sort()).toEqual(["monthly", "seven_day"]);
  await sync(machineId, account(reading(window(1), window(94, "monthly", FRIDAY + 9 * DAY))));
  expect((await open()).map((r) => r.latest.window)).toEqual(["monthly"]);
});

test("a limit with no reset said, or one already past, tells nobody", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading({ kind: "seven_day", usedPercent: 95 })));
  await sync(machineId, account(reading(window(96, "seven_day", Date.now() - 1000))));
  expect(await rows()).toHaveLength(0);
});

test("one account signed in on two computers is told once; another account has its own row", async () => {
  const [here, there] = [await pair(), await pair(f.owner.id, "Laptop")];
  await sync(here, account(reading(window(91))));
  await sync(there, account(reading(window(91)), SECOND));
  expect(await rows()).toHaveLength(1);
  await sync(there, account(reading(window(91)), "0193eeee-0000-4000-8000-000000000003", "work@example.com"));
  expect(await rows()).toHaveLength(2);
});

test("a computer's own sign-in tells whoever connected the computer, while they are in the workspace", async () => {
  const caio = await addMember(f.db, f.org.id, "member", "caio");
  const machineId = await pair(caio.id);
  await storeOwnUsage(deps(), f.org.id, machineId, { codex: reading(window(90)) });
  await storeOwnUsage(deps(), f.org.id, machineId, { codex: reading(window(97)) });
  expect((await open()).map((r) => [r.userId, r.latest.plan, r.latest.provider])).toEqual([
    [caio.id, "ChatGPT", "codex"],
  ]);
  await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, caio.id));
  await storeOwnUsage(deps(), f.org.id, machineId, { claude_code: reading(window(95)) });
  expect(await rows()).toHaveLength(1);
});
