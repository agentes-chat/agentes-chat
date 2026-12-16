import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { authorizeGitHubPreview, privateGitHubPreview, revokeGitHubPreview } from "../src/git/github-preview-grants";
import { setup } from "./fixtures";

test("reader consent is bound to verified identity, workspace, installation, selected repository and object", async () => {
  const f = await setup();
  try {
    const {
      db,
      keyWrapper: wrapper,
      owner: { id: user },
      org: { id: org },
    } = f;
    const url = "https://github.com/sample/demo/issues/5";
    const account = {
      id: crypto.randomUUID(),
      providerId: "github",
      userId: user,
      accountId: "42",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await db.insert(schema.accounts).values(account);
    await db
      .insert(schema.githubAppInstallations)
      .values({ orgId: org, installationId: 11, accountLogin: "sample", accountType: "Organization" });
    let selected = true,
      who = 42,
      deny = false,
      revoke = false,
      calls = 0;
    const http = {
      apiUrl: "https://example.com",
      fetch: Object.assign(
        async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const path = String(input);
          if (path.endsWith("/login/oauth/access_token")) return Response.json({ access_token: "fixture" });
          expect(new Headers(init?.headers).get("authorization")?.endsWith("fixture")).toBe(true);
          if (path.endsWith("/user")) return Response.json({ id: who, login: "sample-user" });
          if (path.includes("/user/installations/11/repositories?"))
            return Response.json({ repositories: selected ? [{ full_name: "sample/demo", private: true }] : [] });
          expect(path).toBe("https://example.com/repos/sample/demo/issues/5");
          calls++;
          if (revoke) revokeGitHubPreview(db, org, user);
          return deny ? new Response(null, { status: 403 }) : Response.json({ title: "Synthetic issue" });
        },
        { preconnect: fetch.preconnect },
      ),
    };
    const consent = () =>
      authorizeGitHubPreview({ db, wrapper, http }, { clientId: "app", clientSecret: "fixture" }, org, user, "fixture");
    const read = (actor = user, tenant = org) => privateGitHubPreview(db, wrapper, http, "app", tenant, actor, url);
    expect(await read()).toBeNull();
    who = 99;
    expect(await consent()).toBe(false);
    who = 42;
    expect(await consent()).toBe(true);
    expect(await read("other")).toBeNull();
    expect(await read(user, crypto.randomUUID())).toBeNull();
    expect((await read())?.title).toBe("Synthetic issue");
    selected = false;
    expect(await read()).toBeNull();
    expect(calls).toBe(1);
    selected = true;
    deny = true;
    expect(await read()).toBeNull();
    expect(calls).toBe(2);
    deny = false;
    revoke = true;
    expect(await read()).toBeNull();
    expect(await read()).toBeNull();
    expect(calls).toBe(3);
    expect(await consent()).toBe(true);
    await db.delete(schema.accounts).where(eq(schema.accounts.id, account.id));
    expect(await read()).toBeNull();
    expect(calls).toBe(3);
  } finally {
    await f.close();
  }
});
