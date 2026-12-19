import { afterEach, expect, test } from "bun:test";
import { installPageOf } from "../src/routes/gadgets";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

test("Connect a Charm: the window waits, the Charm asks from the same network, its person accepts with a name", async () => {
  t = await createTestServer({ env: { GADGET_FIRMWARE_REPO: "Example/agentes-charm" } });
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const { orgId } = await seedOrg(b);
  const res = await b(`/api/app/organizations/${orgId}/gadgets/invites`, { json: {} });
  expect(res.status).toBe(201);
  const invite = (await res.json()) as { server: string; installUrl: string; expiresAt: string };
  expect(invite.server).toBe(t.config.PUBLIC_URL);
  const page = new URL(invite.installUrl);
  expect(page.origin + page.pathname).toBe("https://example.github.io/agentes-charm/");
  expect(page.searchParams.get("servidor")).toBe(t.config.PUBLIC_URL);

  // The Charm asks for a code on the public route, then "Ask to connect": it is told whom it asked.
  const publicPost = (path: string, body: unknown) =>
    t.app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const started = (await (await publicPost("/api/gadgets/pair", { model: "Test", firmware: "0.20.0" })).json()) as {
    deviceCode: string;
    userCode: string;
  };
  const ask = await publicPost("/api/gadgets/pair/ask", { deviceCode: started.deviceCode });
  expect(ask.status).toBe(200);
  expect((await ask.json()) as { asked: string | null }).toEqual({ asked: expect.any(String) });
  expect((await publicPost("/api/gadgets/pair/ask", { deviceCode: "nope" })).status).toBe(404);

  const confirm = await b(`/api/app/organizations/${orgId}/gadgets/pair/${started.userCode}/confirm`, {
    json: { name: "Charm da mesa" },
  });
  expect(confirm.status).toBe(201);
  expect(((await confirm.json()) as { name: string }).name).toBe("Charm da mesa");
  // Someone signed out can't open the window.
  expect((await t.app.request(`/api/app/organizations/${orgId}/gadgets/invites`, { method: "POST" })).status).not.toBe(
    201,
  );
});

test("the install page: the firmware's repository on GitHub Pages; none when the server names no repository", () => {
  expect(installPageOf({}, "https://a.example")).toBeNull();
  expect(installPageOf({ GADGET_FIRMWARE_REPO: "Owner/charm" }, "https://a.example")).toBe(
    "https://owner.github.io/charm/?servidor=https%3A%2F%2Fa.example",
  );
});
