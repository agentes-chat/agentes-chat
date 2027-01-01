/** The routes of many accounts of each person's own (ADR 0408 §7): whose list they give, and one taken back alone. */
import { afterAll, expect, test } from "bun:test";
import { createFakeAppSandbox } from "@agenteschat/adapters/app-sandbox-fake";
import { schema } from "@agenteschat/db";
import { openAccountsApp } from "./accounts-app";
import { type Browser, joinByInvitation } from "./harness";

const INDEX = `
import { account, defineApp, secret, secrets } from "@agenteschat/app";
const mailbox = account({ scope: "person", many: true, hosts: ["mail.example.com"],
  auth: secrets({ password: secret({ label: "Password" }) }) });
export default defineApp({ name: "Accounts", description: "Everyone's mailboxes", language: "en", accounts: { mailbox } });
`;
const sandbox = createFakeAppSandbox();
afterAll(() => sandbox.close());

test("a person's list is read by them alone, whoever looks after the app, and one is taken back without the rest", async () => {
  const { t, db, orgId, appId, owner, ask } = await openAccountsApp(sandbox, INDEX);
  try {
    await db.insert(schema.workspaceAppAudience).values({ orgId, appId, level: "use" });
    const member = await joinByInvitation(t, owner, orgId, "member@example.com");
    const lends = { away: false, hosts: ["mail.example.com"], fields: [] };
    const connect = (key: string, over: string | null = null) =>
      ask(member, "/accounts/mailbox", {
        method: "PUT",
        json: { key, over, fields: { password: { value: `secret of ${key}` } }, lends },
      });
    expect(await connect("home")).toMatchObject({ status: 200, check: null });
    expect(await connect("work")).toMatchObject({ status: 200, check: null });

    const keys = (by: Browser, query: string) => ask(by, `/accounts/mailbox/keys${query}`);
    expect(await keys(member, "?own=true")).toMatchObject({ keys: [{ key: "home" }, { key: "work" }] });
    // The app's owner, who manages the workspace too.
    for (const query of ["?own=true", ""]) expect(await keys(owner, query)).toMatchObject({ status: 200, keys: [] });
    for (const own of ["&own=true", ""])
      expect((await ask(owner, `/accounts/mailbox/key?key=home${own}`)).status).toBe(404);
    expect(await ask(owner, "/accounts")).toMatchObject({
      accounts: [{ account: "mailbox", state: "not_connected", own: { lent: false }, many: { total: 0 } }],
    });
    expect(await ask(member, "/accounts")).toMatchObject({
      accounts: [{ own: { lent: true, away: false }, many: { total: 2, broken: 0, columns: null } }],
    });

    const lend = (by: Browser) =>
      ask(by, "/accounts/mailbox/own", { method: "PUT", json: { ...lends, away: true, over: null } });
    expect((await lend(owner)).status).toBe(409);
    expect(await lend(member)).toMatchObject({ status: 200, accounts: [{ own: { away: true } }] });

    const takeBack = (by: Browser, query = "") => ask(by, `/accounts/mailbox/own${query}`, { method: "DELETE" });
    for (const query of ["?key=home", ""]) expect((await takeBack(owner, query)).status).toBe(404);
    expect(await takeBack(member, "?key=home")).toMatchObject({
      accounts: [{ own: { lent: true }, many: { total: 1 } }],
    });
    expect(await keys(member, "?own=true")).toMatchObject({ keys: [{ key: "work" }] });
    const mine = await member(`/api/app/organizations/${orgId}/me/workspace-apps`);
    expect(await mine.json()).toMatchObject({
      apps: [{ accounts: [{ account: "mailbox", away: true, needsReconnect: false, many: 1 }] }],
    });
    expect(await takeBack(member)).toMatchObject({ accounts: [{ own: { lent: false }, many: { total: 0 } }] });
  } finally {
    await t.close();
  }
}, 30_000);
