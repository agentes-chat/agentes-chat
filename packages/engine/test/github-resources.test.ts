import { expect, test } from "bun:test";
import { githubRef } from "@agenteschat/live/github";
import { publicGitHubReads } from "../src/git/github-resources";

const base = "https://github.com/example/demo";
test("route families preserve the original address", () => {
  for (const [suffix, kind] of Object.entries({
    "": "repository",
    "/issues/1": "issue",
    "/pull/2": "pull",
    "/commit/1234abc": "commit",
    "/actions/runs/3/job/4": "run",
    "/releases/tag/v1": "release",
    "/discussions/1": "discussion",
    "/pull/3#discussion_r42": "comment",
    "/blob/topic/demo/a.ts#L2-L8": "file",
    "/compare/main...head": "compare",
  })) {
    expect(githubRef(base + suffix)).toMatchObject({ kind, url: base + suffix });
  }
  expect(githubRef(base.replace(".com", ".com.example.com"))).toBeNull();
});
test("only concurrent requests by the same reader share a public read", async () => {
  let calls = 0;
  const read = publicGitHubReads({
    apiUrl: "https://example.com",
    fetch: Object.assign(
      async () => {
        calls++;
        return Response.json({ title: "Example" });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const scope = { orgId: "a", connection: "public", viewer: "b", grantVersion: "1" };
  const url = base + "/issues/1";
  const [first] = await Promise.all([read(scope, url), read(scope, url), read({ ...scope, viewer: "c" }, url)]);
  expect(first?.title).toBe("Example");
  expect(calls).toBe(2);
  await read(scope, url);
  expect(calls).toBe(3);
});
