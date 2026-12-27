/** A Workspace app with accounts of outside services, its use of them approved, behind the routes a person calls. */
import { type AppSandbox, singleStoreResolver } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import { submitAppVersion } from "@agenteschat/engine";
import { source } from "../../../packages/adapters/test/app-build-contract";
import { fakeAppDatabases } from "./fake-app-databases";
import { type Browser, browser, createTestServer, seedOrg, signUp } from "./harness";

/** `index`: the app's `index.ts`. `ask`: what a person asks of it, by the end of its address. `t` is closed by the test. */
export async function openAccountsApp(sandbox: AppSandbox, index: string) {
  const { appDatabases, start } = fakeAppDatabases();
  const t = await createTestServer({ appSandbox: sandbox, appDatabases, env: { ALLOW_SIGNUP: "true" } });
  await start(t);
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const { db } = t;
  const [user] = await db.select().from(schema.users);
  const [app] = await db
    .insert(schema.workspaceApps)
    .values({ orgId, handle: "accounts", name: "Accounts", ownerUserId: user?.id })
    .returning();
  const appId = app?.id ?? "";
  const kept = await submitAppVersion(
    {
      ...{ db, blobs: singleStoreResolver(t.adapters.platformBlobs), appSandbox: sandbox },
      rateLimiter: t.adapters.rateLimiter,
    },
    {
      ...{ orgId, appId, base: null, files: source({ "index.ts": index }) },
      ...{ message: "First", by: { userId: user?.id ?? null } },
    },
  );
  if (!kept.ok) throw new Error(JSON.stringify(kept));
  const org = `/api/app/organizations/${orgId}`;
  const ask = async (by: Browser, path: string, init?: Parameters<Browser>[1]) => {
    const res = await by(`${org}/workspace-apps/accounts${path}`, init);
    const said = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, ...said } as Record<string, unknown> & { status: number };
  };
  const { request } = (await ask(owner, "/access")) as unknown as { request: { id: string; pieces: { id: string }[] } };
  await owner(`${org}/workspace-app-requests/${request.id}/decide`, {
    json: { approve: request.pieces.map(({ id }) => ({ id })) },
  });
  return { t, db, orgId, appId, owner, ask };
}
