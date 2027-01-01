/**
 * What the Building guide shows of many accounts that sign in at their service (`packages/app/skills/accounts.md`), as
 * written there: one for each store, and several mailboxes of each person's own. An app made of it is built, connected and
 * run, over the service of `stores-app.ts`.
 */
import { afterAll, afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  type AccountLends,
  changeAppAccess,
  decideReachRequest,
  drainOutbox,
  EXECUTION_JOB,
  listAccountKeys,
} from "../src/index";
import { executionsSandbox } from "./executions-app";
import { addMember } from "./fixtures";
import { openStores, type StoresApp, type StoresService, storesService } from "./stores-app";

setDefaultTimeout(60_000);
const guide = await Bun.file(new URL("../../app/skills/accounts.md", import.meta.url)).text();
/** The blocks of code under a heading, in order. */
const blocksOf = (heading: string) => {
  const [, about = ""] = guide.split(`\n${heading}\n`);
  return [...(about.split(/\n#{2,3} /)[0] ?? "").matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map(([, code = ""]) => code);
};

const sandbox = executionsSandbox();
afterAll(() => sandbox.close());
let service: StoresService;
let s: StoresApp | undefined;
beforeEach(() => {
  service = storesService();
});
afterEach(async () => {
  await s?.close();
  s = undefined;
  service.stop();
}, 60_000);

/** Its executions, until they have nothing left to do. */
async function summedUp(app: StoresApp) {
  const jobs = { [EXECUTION_JOB]: app.executions.run };
  do await app.executions.tick();
  while ((await drainOutbox(app.f.db, jobs, { now: app.now() })) > 0);
}

test("one for each store: each is connected at the service, and the code uses the one it means", async () => {
  const [declared, used] = blocksOf("### Many that sign in");
  const index = `import { account, defineApp, mutation, oauth2, z } from "@agenteschat/app";
export default defineApp({ name: "Stores", description: "Looks after stores", language: "en",
  accounts: { ${declared} },
  tools: {
    orders: mutation({ description: "The orders of one", input: z.object({ store: z.string() }) }, async (ctx, { store }) => {
      ${used}
      return orders;
    }),
  },
});`;
  s = await openStores(sandbox, service, index);
  await s.signIn("north");
  await s.signIn("south");
  expect((await listAccountKeys(s.f.db, s.asking, "store", {})).keys).toMatchObject([
    { key: "north", connectedAs: "The north store" },
    { key: "south", connectedAs: "The south store" },
  ]);
  expect(await s.call("orders", { store: "north" })).toBe("orders of north");
  expect(await s.call("orders", { store: "south" })).toBe("orders of south");
});

test("several of each person's own: whoever asks gets theirs, and a Step names whose it means", async () => {
  const [declared, asks, step] = blocksOf("### Several of each person's own");
  const index = `import { account, AppError, defineApp, durable, mutation, oauth2, query, z } from "@agenteschat/app";
export default defineApp({ name: "Digest", description: "Sums up mail", language: "en",
  accounts: { ${declared} },
  durable: {
    digest: durable({ input: z.object({ person: z.string(), mailbox: z.string() }) }, async (step, { person, mailbox }) => {
      await step.do("read the mail", async (ctx) => { ${step} });
    }),
  },
  tools: {
    ask: mutation({ description: "Sums up", input: z.object({}) }, async (ctx) => { ${asks} }),
    digests: query({ description: "What was summed up", input: z.object({}) }, async (ctx) =>
      (await ctx.sql.exec("select person, text from digests order by text")).rows),
  },
});`;
  const tables = {
    "migrations/0001_digests.sql":
      "create table digests (id bigint generated always as identity primary key, person text, text text);",
  };
  s = await openStores(sandbox, service, index, { account: "mail", tables });
  const { db } = s.f;
  const ana = s.f.owner.id;
  const bia = (await addMember(db, s.f.org.id, "member", "Bia")).id;
  const { request } = await changeAppAccess(s.deps, s.asking, {
    changes: [{ who: { type: "person", id: bia }, level: "use" }],
  });
  if (!request) throw new Error("nothing was asked");
  const ticks = request.pieces.map(({ id }) => ({ id }));
  await decideReachRequest(s.deps, { ...s.asking, request: request.id }, ticks);

  const lends: AccountLends = { away: true, hosts: ["api.mail.example.com"], fields: [] };
  await s.signIn("work", ana, lends);
  await s.signIn("home", ana, lends);
  await s.signIn("biawork", bia, lends);
  await s.call("ask", {}, ana);
  await summedUp(s);
  expect(await s.call("digests")).toEqual([
    { person: ana, text: "unread of home" },
    { person: ana, text: "unread of work" },
  ]);
  await s.call("ask", {}, bia);
  await summedUp(s);
  expect(await s.call("digests")).toContainEqual({ person: bia, text: "unread of biawork" });
  expect(await s.call("digests")).toHaveLength(3);
});
