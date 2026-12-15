import { afterEach, expect, test } from "bun:test";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

test("ALLOW_WORKSPACE_CREATION off: the installation's owner makes a workspace, everyone else is refused", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", ALLOW_WORKSPACE_CREATION: "false" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const other = browser(t);
  await signUp(other, "other@example.com");

  const refused = await other("/api/app/organizations", { json: { name: "Mine" } });
  expect(refused.status).toBe(403);
  expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("org.create_disabled");

  const made = await owner("/api/app/organizations", { json: { name: "Team" } });
  expect(made.status).toBe(201);
});

test("on (the default), anyone may", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const other = browser(t);
  await signUp(other, "other@example.com");
  expect((await other("/api/app/organizations", { json: { name: "Mine" } })).status).toBe(201);
});
