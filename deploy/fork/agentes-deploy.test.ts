import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The fork deploy's image cleanup, run as written in agentes-deploy.sh against a stand-in for docker. The rest of the
// script needs root-owned directories, GitHub and PostgreSQL, so only the cleanup and its call site are extracted.
const script = readFileSync(join(import.meta.dir, "agentes-deploy.sh"), "utf8");
const dir = mkdtempSync(join(tmpdir(), "agentes-fork-deploy-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function extract(pattern: RegExp): string {
  const match = pattern.exec(script);
  if (!match) throw new Error(`not found in agentes-deploy.sh: ${pattern}`);
  return match[0];
}

const say = extract(/^say\(\) \{.*\}$/m);
const imageId = extract(/^image_id\(\) \{.*\}$/m);
const prune = extract(/^prune_images\(\) \{\n[\s\S]*?\n\}$/m);
const callSite = extract(/^if \[ "\$restore" = 0 \]; then\n {2}\(prune_images\)[^\n]*\nfi$/m);

const bin = join(dir, "bin");
mkdirSync(bin);
function stub(name: string, body: string) {
  writeFileSync(join(bin, name), body);
  chmodSync(join(bin, name), 0o755);
}
// State files: `images` ("repository tag id", newest first), `containers` ("container image-id", or "-" for one that
// is gone by the time it's inspected), `rmi-fails` (refs
// whose removal fails). Every call goes to `calls`.
stub(
  "docker",
  `#!/bin/sh
s=$STUB_STATE
echo "docker $*" >>"$s/calls"
case "$*" in
"ps -aq --no-trunc") cut -d' ' -f1 "$s/containers" ;;
"inspect --format {{.Image}} "*)
  shift 3
  for c in "$@"; do awk -v c="$c" '$1 == c && $2 != "-" { print $2; found = 1 } END { exit !found }' "$s/containers" || exit 1; done ;;
"image inspect --format {{.Id}} "*) awk -v ref="$5" '$1 ":" $2 == ref { print $3; found = 1 } END { exit !found }' "$s/images" ;;
"image ls --no-trunc --format "*) awk -v repo="$6" '$1 == repo' "$s/images" ;;
"rmi "*)
  if grep -Fxq "$2" "$s/rmi-fails"; then echo "conflict: unable to remove $2" >&2; exit 1; fi
  awk -v ref="$2" '$1 ":" $2 != ref' "$s/images" >"$s/images.new" && mv "$s/images.new" "$s/images" ;;
"image prune -f") ;;
*) echo "unexpected docker $*" >&2; exit 1 ;;
esac
`,
);
stub(
  "df",
  `#!/bin/sh
echo "Filesystem Size Used Avail Use% Mounted on"
echo "/dev/root 77G 13G 64G 17% /"
`,
);

const sha = (c: string) => c.repeat(40);
const live = sha("e");
const previous = sha("d");
const older = [sha("c"), sha("b"), sha("a")];
const app = (s: string) => `ghcr.io/educup/agentes:sha-${s}`;
const backup = (s: string) => `ghcr.io/educup/agentes-backup:sha-${s}`;

/** Newest first, as `docker image ls` lists them. */
function images(): string[] {
  const lines: string[] = [];
  for (const [i, s] of [live, previous, ...older].entries()) {
    lines.push(`ghcr.io/educup/agentes sha-${s} sha256:app${i}`);
  }
  for (const [i, s] of [live, previous, ...older].entries()) {
    lines.push(`ghcr.io/educup/agentes-backup sha-${s} sha256:backup${i}`);
  }
  return [
    ...lines,
    "ghcr.io/educup/agentes next sha256:moving",
    "ghcr.io/educup/agentes-speech latest sha256:speech",
    "caddy 2 sha256:caddy",
    "pgvector/pgvector 0.8.7-pg18 sha256:pgvector",
  ];
}

let runs = 0;
function deploy(options: {
  env?: Record<string, string>;
  dotenv?: string;
  restore?: boolean;
  containers?: string[];
  rmiFails?: string[];
}) {
  runs += 1;
  const cwd = join(dir, `run-${runs}`);
  const state = join(cwd, "state");
  const work = join(cwd, "work");
  mkdirSync(state, { recursive: true });
  mkdirSync(work);
  writeFileSync(join(cwd, ".env"), options.dotenv ?? "AGENTES_IMAGE=whatever\n");
  writeFileSync(join(state, "images"), `${images().join("\n")}\n`);
  writeFileSync(
    join(state, "containers"),
    (options.containers ?? ["pg sha256:pgvector", "web sha256:app0", "cron sha256:backup0"])
      .map((l) => `${l}\n`)
      .join(""),
  );
  writeFileSync(join(state, "rmi-fails"), (options.rmiFails ?? []).map((l) => `${l}\n`).join(""));
  writeFileSync(join(state, "calls"), "");
  writeFileSync(join(work, "old.config"), JSON.stringify({ services: { backup: { image: backup(previous) } } }));
  const harness = [
    "set -eu",
    say,
    imageId,
    `sha=${live}`,
    `app=${app(live)}`,
    `backup=${backup(live)}`,
    "app_id=sha256:app0",
    `previous=${app(previous)}`,
    "previous_id=sha256:app1",
    `work=${work}`,
    `restore=${options.restore ? 1 : 0}`,
    prune,
    callSite,
    'say "finished"',
  ].join("\n");
  writeFileSync(join(cwd, "harness.sh"), `${harness}\n`);
  const run = Bun.spawnSync(["sh", join(cwd, "harness.sh")], {
    cwd,
    env: { PATH: `${bin}:${process.env.PATH}`, STUB_STATE: state, ...options.env },
  });
  const left = readFileSync(join(state, "images"), "utf8");
  return {
    exitCode: run.exitCode,
    stdout: run.stdout.toString(),
    stderr: run.stderr.toString(),
    calls: readFileSync(join(state, "calls"), "utf8").trim().split("\n").filter(Boolean),
    has: (ref: string) => left.split("\n").some((l) => `${l.split(" ")[0]}:${l.split(" ")[1]}` === ref),
  };
}

describe("deploy/fork/agentes-deploy.sh image cleanup", () => {
  test("keeps the live and previous SHAs' app and backup images and removes older ones", () => {
    const r = deploy({});
    expect(r.exitCode).toBe(0);
    for (const s of [live, previous]) {
      expect(r.has(app(s))).toBe(true);
      expect(r.has(backup(s))).toBe(true);
    }
    for (const s of older) {
      expect(r.has(app(s))).toBe(false);
      expect(r.has(backup(s))).toBe(false);
    }
    expect(r.calls).toContain("docker image prune -f");
    expect(r.stdout).toContain(`removed old images: agentes:sha-${sha("c").slice(0, 12)}`);
    expect(r.stdout).toContain("disk after image cleanup: 13G used of 77G (17%), 64G free");
    expect(r.stdout).toContain("agentes-deploy: finished");
  });

  test("keeps images outside the fork repositories and fork tags it doesn't manage", () => {
    const r = deploy({});
    for (const ref of [
      "ghcr.io/educup/agentes:next",
      "ghcr.io/educup/agentes-speech:latest",
      "caddy:2",
      "pgvector/pgvector:0.8.7-pg18",
    ]) {
      expect(r.has(ref)).toBe(true);
    }
    expect(
      r.calls
        .filter((c) => c.startsWith("docker rmi "))
        .every((c) => /^docker rmi ghcr\.io\/educup\/agentes(-backup)?:sha-[0-9a-f]{40}$/.test(c)),
    ).toBe(true);
  });

  test("keeps an old image a stopped container still uses", () => {
    const r = deploy({ containers: ["pg sha256:pgvector", "web sha256:app0", "oneoff sha256:app3"] });
    expect(r.exitCode).toBe(0);
    expect(r.has(app(sha("b")))).toBe(true);
    expect(r.has(app(sha("c")))).toBe(false);
    expect(r.has(app(sha("a")))).toBe(false);
  });

  test("AGENTES_KEEP_IMAGES keeps newer SHAs beyond live and previous", () => {
    const r = deploy({ env: { AGENTES_KEEP_IMAGES: "3" } });
    expect(r.has(app(sha("c")))).toBe(true);
    expect(r.has(backup(sha("c")))).toBe(true);
    expect(r.has(app(sha("b")))).toBe(false);
  });

  test("AGENTES_KEEP_IMAGES below 2 still keeps the rollback target", () => {
    const r = deploy({ env: { AGENTES_KEEP_IMAGES: "1" } });
    expect(r.has(app(previous))).toBe(true);
    expect(r.has(backup(previous))).toBe(true);
    expect(r.has(app(sha("c")))).toBe(false);
  });

  for (const value of ["0", "off"]) {
    test(`AGENTES_KEEP_IMAGES=${value} removes nothing`, () => {
      const r = deploy({ env: { AGENTES_KEEP_IMAGES: value } });
      expect(r.exitCode).toBe(0);
      expect(r.calls).toEqual([]);
      expect(r.stdout).toContain(`image cleanup is off (AGENTES_KEEP_IMAGES=${value})`);
    });
  }

  test("reads AGENTES_KEEP_IMAGES from the server's .env", () => {
    const r = deploy({ dotenv: 'AGENTES_IMAGE=whatever\nAGENTES_KEEP_IMAGES="0"\n' });
    expect(r.calls).toEqual([]);
  });

  test("an invalid AGENTES_KEEP_IMAGES skips cleanup without failing the deploy", () => {
    const r = deploy({ env: { AGENTES_KEEP_IMAGES: "two" } });
    expect(r.exitCode).toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.stderr).toContain("image cleanup did not finish; the deploy stands");
  });

  test("a failing docker rmi doesn't fail the deploy and the rest is still removed", () => {
    const r = deploy({ rmiFails: [app(sha("c"))] });
    expect(r.exitCode).toBe(0);
    expect(r.has(app(sha("c")))).toBe(true);
    expect(r.has(app(sha("b")))).toBe(false);
    expect(r.calls).toContain("docker image prune -f");
    expect(r.stderr).toContain(`could not remove ${app(sha("c"))}`);
    expect(r.stderr).toContain("image cleanup did not finish; the deploy stands");
    expect(r.stdout).toContain("agentes-deploy: finished");
  });

  test("a docker failure while listing removes nothing and doesn't fail the deploy", () => {
    // `ps` lists a container `inspect` can't find: the in-use set is unknown, so nothing is removed.
    const r = deploy({ containers: ["web sha256:app0", "ghost -"] });
    expect(r.exitCode).toBe(0);
    expect(r.calls.some((c) => c.startsWith("docker rmi"))).toBe(false);
    expect(r.stderr).toContain("image cleanup did not finish; the deploy stands");
  });

  test("a restore from dump doesn't clean up", () => {
    const r = deploy({ restore: true });
    expect(r.exitCode).toBe(0);
    expect(r.calls).toEqual([]);
  });

  test("only the forward deploy's success path runs the cleanup", () => {
    expect(script.match(/\(prune_images\)/g)).toHaveLength(1);
    const tail = script.slice(script.indexOf('say "live: $app"'));
    expect(tail).toContain(callSite);
    expect(script.slice(0, script.indexOf('say "live: $app"'))).not.toContain("(prune_images)");
  });
});
