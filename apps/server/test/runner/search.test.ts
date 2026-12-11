import { afterEach, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { MachineReplies, MachineRequest } from "@agenteschat/adapters/machine-protocol";
import { MAX_INLINE_FILE_BYTES } from "@agenteschat/adapters/machine-protocol";
import { type HandlerContext, handleRequest, type RequestScope } from "../../runner/handlers";
import { searchFiles } from "../../runner/search";
import { errorCode, removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

const posix = process.platform !== "win32";
const AGENT = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0000", handle: "dev", name: "Dev" };
const scope = (): RequestScope => ({ signal: new AbortController().signal, output: () => {} });

function setup() {
  const ws = tempDir("ws-");
  const granted = tempDir("grant-");
  const outside = tempDir("out-");
  dirs.push(ws, granted, outside);
  const ctx: HandlerContext = {
    workspaceReal: ws,
    exec: true,
    token: "agm_x",
    access: () => ({
      folders: [{ path: granted, agents: [AGENT.id] }],
      tools: { claude: false, codex: false, commands: true },
    }),
  };
  return { ctx, granted, outside };
}

const put = (file: string, content: string | Buffer) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
};

/** A granted folder with a match in every kind of file the search must leave out, and two it must find. */
function plant(granted: string, outside: string) {
  put(path.join(granted, "src", "a.ts"), "const needle = 1;\nother\nneedle again\n");
  put(path.join(granted, ".env"), "TOKEN=needle\n");
  put(path.join(granted, ".env.example"), "TOKEN=needle-here\n");
  put(path.join(granted, "id_rsa"), "needle\n");
  put(path.join(granted, "deploy.pem"), "needle\n");
  put(path.join(granted, "conf", "credentials.json"), '{"needle": 1}\n');
  put(path.join(granted, ".hidden", "x.ts"), "needle\n");
  put(path.join(granted, "node_modules", "pkg", "index.js"), "needle\n");
  put(path.join(granted, "big.txt"), `needle\n${"x".repeat(MAX_INLINE_FILE_BYTES)}`);
  put(path.join(granted, "bin.dat"), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from("needle")]));
  put(path.join(outside, "secret.txt"), "needle outside\n");
  symlinkSync(path.join(outside, "secret.txt"), path.join(granted, "out-link.txt"));
  symlinkSync(outside, path.join(granted, "out-dir"));
  symlinkSync(path.join(granted, "src"), path.join(granted, "src-dir"));
  symlinkSync(path.join(granted, ".env"), path.join(granted, "env-link.txt"));
  symlinkSync(path.join(granted, "src", "a.ts"), path.join(granted, "in-link.txt"));
}

const search = (ctx: HandlerContext, req: Partial<Extract<MachineRequest, { op: "search" }>>) =>
  handleRequest(
    ctx,
    { op: "search", path: "", pattern: "needle", maxResults: 200, contextLines: 0, ...req, agent: AGENT },
    scope(),
  ) as Promise<MachineReplies["search"]>;

test.skipIf(!posix)(
  "search: only plain files inside the folder; links out, linked folders, hidden, secret-named, big and binary files are left out",
  async () => {
    const { ctx, granted, outside } = setup();
    plant(granted, outside);
    const found = await search(ctx, { path: granted });
    const shown = (p: string) => `${granted}/${p}`.split(path.sep).join("/");
    expect(found).toEqual({
      hits: [
        { path: shown("in-link.txt"), line: 1, text: "const needle = 1;" },
        { path: shown("in-link.txt"), line: 3, text: "needle again" },
        { path: shown("src/a.ts"), line: 1, text: "const needle = 1;" },
        { path: shown("src/a.ts"), line: 3, text: "needle again" },
      ],
      truncated: false,
    });
    // Named as the start, a hidden folder of the agent's own is searched, as read_file reads it; a secret one never.
    expect((await search(ctx, { path: path.join(granted, ".hidden") })).hits).toHaveLength(1);
    expect(await errorCode(() => search(ctx, { path: path.join(granted, ".env") }))).toBe("bad_request");
    expect(await errorCode(() => search(ctx, { path: outside }))).toBe("not_allowed");
    expect(await errorCode(() => search(ctx, { path: path.join(granted, "out-dir") }))).toBe("not_allowed");
  },
);

test.skipIf(!posix)(
  "read_file refuses secret names in the agent's folder and in a granted folder, not only in its home",
  async () => {
    const { ctx, granted, outside } = setup();
    plant(granted, outside);
    const read = (p: string) => handleRequest(ctx, { op: "read", path: p, maxBytes: 1000, agent: AGENT }, scope());
    for (const name of [".env", "id_rsa", "deploy.pem", "conf/credentials.json", "env-link.txt"]) {
      expect(await errorCode(() => read(path.join(granted, name)))).toBe("bad_request");
    }
    expect(await errorCode(() => read(path.join(granted, ".env.example")))).toBe("ok");
    expect(await errorCode(() => read(path.join(granted, "src", "a.ts")))).toBe("ok");
    // The agent's own folder: relative paths.
    const write = (p: string) =>
      handleRequest(
        ctx,
        { op: "write", path: p, base64: Buffer.from("needle").toString("base64"), agent: AGENT },
        scope(),
      );
    await write(".env.local");
    await write("notes.md");
    expect(await errorCode(() => read(".env.local"))).toBe("bad_request");
    expect(await errorCode(() => read("notes.md"))).toBe("ok");
    expect((await search(ctx, {})).hits.map((h) => h.path)).toEqual(["notes.md"]);
  },
);

test("search: regex, case, glob, context and the cap", async () => {
  const root = tempDir("search-");
  dirs.push(root);
  put(path.join(root, "a.ts"), "one\nTwo\nthree\nfour two\nfive\n");
  put(path.join(root, "b.md"), "two\n");
  const run = (o: Partial<Parameters<typeof searchFiles>[0]>) =>
    searchFiles({ root, start: { abs: root, rel: "" }, pattern: "two", maxResults: 200, contextLines: 0, ...o });
  expect((await run({})).hits.map((h) => `${h.path}:${h.line}`)).toEqual(["a.ts:4", "b.md:1"]);
  expect((await run({ caseInsensitive: true, glob: "*.ts" })).hits.map((h) => h.line)).toEqual([2, 4]);
  expect((await run({ pattern: "^t", regex: true })).hits.map((h) => `${h.path}:${h.line}`)).toEqual([
    "a.ts:3",
    "b.md:1",
  ]);
  // Literal by default: a dot is a dot.
  expect((await run({ pattern: "t.o" })).hits).toEqual([]);
  expect(await run({ pattern: "four", contextLines: 1 })).toEqual({
    hits: [
      { path: "a.ts", line: 3, text: "three", context: true },
      { path: "a.ts", line: 4, text: "four two" },
      { path: "a.ts", line: 5, text: "five", context: true },
    ],
    truncated: false,
  });
  expect(await run({ caseInsensitive: true, maxResults: 1 })).toEqual({
    hits: [{ path: "a.ts", line: 2, text: "Two" }],
    truncated: true,
  });
  expect(await errorCode(() => run({ pattern: "(", regex: true }))).toBe("bad_request");
  // A file holding a saved secret is left out; a saved value is redacted from what comes back.
  const held = path.join(root, "b.md");
  expect(
    await run({ pattern: "four", skip: (abs) => abs === held, redact: (t) => t.replaceAll("two", "[secret:X]") }),
  ).toEqual({ hits: [{ path: "a.ts", line: 4, text: "four [secret:X]" }], truncated: false });
  expect((await run({ skip: (abs) => abs === held })).hits.map((h) => h.path)).toEqual(["a.ts"]);
});

test("search: a pattern that backtracks without end is stopped by the budget, not the runner", async () => {
  const root = tempDir("search-");
  dirs.push(root);
  put(path.join(root, "slow.txt"), `${"x".repeat(30)}\n`.repeat(50));
  const started = Date.now();
  const found = await searchFiles({
    root,
    start: { abs: root, rel: "" },
    pattern: "(x+x+)+y",
    regex: true,
    maxResults: 10,
    contextLines: 0,
    budgetMs: 200,
  });
  expect(found).toEqual({ hits: [], truncated: true });
  expect(Date.now() - started).toBeLessThan(5000);
});
