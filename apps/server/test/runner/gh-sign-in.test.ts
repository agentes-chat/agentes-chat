import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ghSignInEnv, ownGhConfigDir, ownGhSignIn } from "../../runner/gh-sign-in";
import { handleRequest, type RequestScope } from "../../runner/handlers";
import { agentSecrets } from "../../runner/secrets";
import { removeDirs, tempDir } from "./helpers";

const TOKEN = `ghs_123_eyJhbGciOiJSUzI1NiJ9.${"e".repeat(420)}.${"s-ig_".repeat(16)}`;
const NEXT = `ghs_123_eyJhbGciOiJSUzI1NiJ9.${"f".repeat(420)}.${"s-ig_".repeat(16)}`;
const dev = { id: "01a142cb-489d-7000-87a3-efb5adb382ca", handle: "dev" };
const hasGh = spawnSync("gh", ["--version"]).status === 0;

const dirs: string[] = [];
const KEYS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_CONFIG_DIR"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
let own = "";

beforeEach(() => {
  own = tempDir("gh-own-");
  dirs.push(own);
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  process.env.GH_CONFIG_DIR = own;
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  removeDirs(dirs);
});

describe("gh signed in as the app", () => {
  test("the config gh reads: the token in a folder only the agent reads, no keyring migration, no prompt", () => {
    const dir = path.join(tempDir("gh-dir-"), "gh");
    dirs.push(path.dirname(dir));
    const env = ghSignInEnv(dir, TOKEN);
    expect(env).toEqual({ GH_CONFIG_DIR: dir, GH_TOKEN: "", GITHUB_TOKEN: "", GH_PROMPT_DISABLED: "1" });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    for (const f of ["config.yml", "hosts.yml"]) expect(statSync(path.join(dir, f)).mode & 0o777).toBe(0o600);
    expect(readFileSync(path.join(dir, "config.yml"), "utf8")).toContain('version: "1"');
    expect(readFileSync(path.join(dir, "hosts.yml"), "utf8")).toContain(`oauth_token: "${TOKEN}"`);
    ghSignInEnv(dir, NEXT);
    expect(readFileSync(path.join(dir, "hosts.yml"), "utf8")).not.toContain(TOKEN);
    expect(ghSignInEnv(dir, "ghp_a_personal_token_is_never_written_000000")).toBeNull();
  });

  test("a gh the computer already signed in keeps its own sign-in", () => {
    expect(ownGhSignIn(process.env)).toBe(false);
    writeFileSync(path.join(own, "hosts.yml"), "github.com:\n    user: ana\n");
    expect(ownGhSignIn(process.env)).toBe(true);
    expect(ownGhSignIn({ GH_TOKEN: "x" }, "linux", own)).toBe(true);
    expect(ownGhConfigDir({ XDG_CONFIG_HOME: "/x" }, "linux", "/h")).toBe("/x/gh");
    expect(ownGhConfigDir({}, "linux", "/h")).toBe("/h/.config/gh");
  });

  test("the agent's commands get the sign-in, never see the token; none without one or over the computer's own", async () => {
    const ws = tempDir("gh-ws-");
    const home = tempDir("gh-home-");
    dirs.push(ws, home);
    const secretsDir = path.join(home, "secrets");
    const agent = { ...dev, github: TOKEN };
    const secrets = await agentSecrets(secretsDir, agent);
    const ghDir = secrets?.env.GH_CONFIG_DIR ?? "";
    expect(ghDir.startsWith(secretsDir)).toBe(true);
    expect(secrets?.env.GH_TOKEN).toBe("");
    expect(secrets?.redact(`token ${TOKEN}`)).not.toContain(TOKEN);

    const scope: RequestScope = { signal: new AbortController().signal, output: () => {} };
    const ctx = { workspaceReal: ws, exec: true, token: "agm_x", secretsDir };
    const command = `printf '%s [%s]\\n' "$GH_CONFIG_DIR" "$GH_TOKEN"; cat "$GH_CONFIG_DIR/hosts.yml"`;
    const out = (await handleRequest(
      ctx,
      { agent, op: "exec", command, timeoutSeconds: 30, stream: false },
      scope,
    )) as {
      stdout: string;
    };
    expect(out.stdout).toContain(`${ghDir} []`);
    expect(out.stdout).toContain("oauth_token");
    expect(out.stdout).not.toContain(TOKEN);

    if (hasGh) {
      const gh = spawnSync("gh", ["auth", "token"], { env: { ...process.env, ...secrets?.env }, encoding: "utf8" });
      expect(gh.stdout.trim()).toBe(TOKEN);
    }

    expect((await agentSecrets(secretsDir, dev))?.env.GH_CONFIG_DIR).toBeUndefined();
    writeFileSync(path.join(own, "hosts.yml"), "github.com:\n    user: ana\n");
    expect((await agentSecrets(secretsDir, agent))?.env.GH_CONFIG_DIR).toBeUndefined();
  });
});
