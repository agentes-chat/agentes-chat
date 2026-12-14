import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const workflows = join(import.meta.dir, "../.github/workflows");
const workflow = (name: string) => Bun.YAML.parse(readFileSync(join(workflows, `${name}.yml`), "utf8"));

describe("pushes to main", () => {
  const { jobs } = workflow("ci") as { jobs: { changes: { steps: { id: string; run: string }[] } } };
  const step = (id: string) => {
    const script = jobs.changes.steps.find((s) => s.id === id)?.run;
    if (!script) throw new Error(`Missing CI step ${id}`);
    return script;
  };
  const cwd = mkdtempSync(join(tmpdir(), "ci-main-"));
  afterAll(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null" },
    }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "ci@example.com");
  git("config", "user.name", "CI");
  const commit = (file: string) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), file);
    git("add", file);
    git("commit", "-qm", file);
    return git("rev-parse", "HEAD");
  };
  const green = commit("first");
  commit("apps/server/change.ts");
  commit("apps/web/change.tsx");
  const head = commit("docs/guide.md");

  // Run the workflow's shell against real commits, with only gh replaced.
  writeFileSync(join(cwd, "gh"), '#!/bin/sh\necho "$2" > request\necho "$LAST_GREEN"\nexit "$STATUS"\n', {
    mode: 0o755,
  });
  const resolve = (base: string, status = 0) => {
    const output = join(cwd, "output");
    const env = join(cwd, "env");
    for (const file of [output, env]) writeFileSync(file, "");
    execFileSync("bash", ["-eo", "pipefail", "-c", step("main")], {
      cwd,
      env: {
        PATH: `${cwd}:${process.env.PATH}`,
        GITHUB_SHA: head,
        GITHUB_REPOSITORY: "acme/app",
        GITHUB_OUTPUT: output,
        GITHUB_ENV: env,
        LAST_GREEN: base,
        STATUS: String(status),
      },
    });
    return { output: readFileSync(output, "utf8").trim(), env: readFileSync(env, "utf8").trim() };
  };

  test("a docs push still covers the changes in the pushes it replaced", () => {
    const { output, env } = resolve(green);
    expect(readFileSync(join(cwd, "request"), "utf8").trim()).toBe(
      "repos/acme/app/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=1",
    );
    expect(output).toBe(`base=${green}`);
    expect(env).toBe("");
    expect(git("diff", "--name-only", output.slice("base=".length), head).split("\n")).toEqual([
      "apps/server/change.ts",
      "apps/web/change.tsx",
      "docs/guide.md",
    ]);
  });

  test("no usable green ancestor means every check, including the image", () => {
    const newer = commit("later");
    for (const base of ["", "not-a-sha", head, newer]) expect(resolve(base)).toEqual({ output: "", env: "ALL=true" });
    expect(resolve(green, 1)).toEqual({ output: "", env: "ALL=true" });
    const output = join(cwd, "groups");
    execFileSync("bash", ["-eo", "pipefail", "-c", step("groups")], {
      cwd,
      env: { ALL: "true", CODE: "", CHANGES: "[]", GITHUB_OUTPUT: output },
    });
    expect(readFileSync(output, "utf8").trim().split("\n").sort()).toEqual(
      ["backend", "code", "desktop", "docker", "image", "mobile", "shared", "web"].map((group) => `${group}=true`),
    );
  });
});

const captures = (name: string) => {
  const { on } = workflow(name) as { on: { pull_request: { paths: string[] }; push: { paths: string[] } } };
  expect(on.push.paths).toEqual(on.pull_request.paths);
  // GitHub applies the positive and negative patterns in order, with the last match winning.
  return (file: string) => {
    let take = false;
    for (const pattern of on.pull_request.paths) {
      if (new Bun.Glob(pattern.replace(/^!/, "")).match(file)) take = !pattern.startsWith("!");
    }
    return take;
  };
};

test("only start the suites that draw the changed files", () => {
  const web = captures("catalog");
  const phone = captures("phone");
  const paths = {
    web: [
      "apps/web/src/styles.css",
      "apps/desktop/stories/App.stories.tsx",
      "packages/ui/src/components/Button.tsx",
      "packages/engine/src/email.ts",
      "scripts/catalog/capture.ts",
    ],
    phone: [
      "apps/mobile/app/index.tsx",
      "apps/mobile/src/ui/theme.tsx",
      "apps/mobile/pictures/worlds.ts",
      "scripts/catalog/phone.ts",
    ],
    both: [
      "apps/web/test/fake-api.ts",
      "apps/web/stories/english.ts",
      "packages/ui/src/sky/chart.ts",
      "packages/i18n/src/en.ts",
      "packages/tokens/src/data.ts",
      ".github/workflows/picture-base.yml",
    ],
    neither: [
      "apps/web/test/view.test.tsx",
      "apps/mobile/test/theme.test.ts",
      "packages/client/test/panel.test.ts",
      "apps/mobile/versions.json",
      "apps/mobile/src/ui/icons.material.ios.ts",
      "tools/catalog/README.md",
      "packages/providers/src/cli-pins.ts",
      ".github/workflows/ios.yml",
      "apps/server/src/app.ts",
    ],
  };
  for (const [suite, files] of Object.entries(paths)) {
    for (const file of files) {
      expect(web(file), file).toBe(suite === "web" || suite === "both");
      expect(phone(file), file).toBe(suite === "phone" || suite === "both");
    }
  }
});

test("no store build names the made-up workspace's flag", () => {
  const naming = readdirSync(workflows).filter((f) =>
    readFileSync(join(workflows, f), "utf8").includes("EXPO_PUBLIC_PICTURES"),
  );
  // ci.yml sets it only to see it refused.
  expect(naming.filter((f) => f !== "phone.yml" && f !== "ci.yml")).toEqual([]);
});
