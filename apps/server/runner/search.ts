import { type EventEmitter, once } from "node:events";
import type { Dirent } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { isSecretRead } from "@agenteschat/adapters/command-policy";
import { type FileMatch, MAX_INLINE_FILE_BYTES } from "@agenteschat/adapters/machine-protocol";
import { RunnerError } from "./errors";
import { isInside } from "./paths";

/** How long one search may take; past it, what was found so far comes back `truncated`. */
export const SEARCH_BUDGET_MS = 10_000;
/** Characters of a line the pattern is tried on, and characters of it sent back: a minified line is noise. */
const MATCH_CHARS = 2000;
const SHOWN_CHARS = 400;
/** As git: a NUL byte in the first 8000 bytes makes a file binary. */
const BINARY_PROBE = 8000;
/** Folders a walk never enters: installed packages, not the code being searched. Named as the start, they are. */
const SKIPPED_DIRS = new Set(["node_modules"]);

/**
 * Matches lines in a worker thread, so a pattern that backtracks without end is ended with the thread (`terminate`)
 * when the budget runs out, instead of freezing the runner. It answers the indexes of the matching lines.
 */
const MATCHER = `const { parentPort, workerData } = require("node:worker_threads");
const re = new RegExp(workerData.source, workerData.flags);
parentPort.on("message", ({ lines, max }) => {
  const found = [];
  for (let i = 0; i < lines.length && found.length < max; i++) if (re.test(lines[i])) found.push(i);
  parentPort.postMessage(found);
});`;

export interface SearchOptions {
  /** The real folder nothing may leave: the agent's folder, an allowed folder, or its home. */
  root: string;
  /** Where the search starts (a real path inside `root`, a file or a folder) and how its paths are shown. */
  start: { abs: string; rel: string };
  pattern: string;
  regex?: boolean;
  /** On file names: `*` and `?` as a shell takes them (`*.ts`, `test_?.py`). */
  glob?: string;
  caseInsensitive?: boolean;
  maxResults: number;
  contextLines: number;
  /** Real paths to leave out too: files that hold the agent's saved secrets, a browser profile. */
  skip?: (abs: string) => boolean;
  /** The agent's saved values out of what is sent back. */
  redact?: (text: string) => string;
  budgetMs?: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const globRe = (glob: string) =>
  new RegExp(
    `^${glob
      .split("")
      .map((c) => (c === "*" ? ".*" : c === "?" ? "." : escapeRe(c)))
      .join("")}$`,
  );
const slashed = (p: string) => p.split(path.sep).join("/");
const hiddenUnder = (base: string, abs: string) =>
  path
    .relative(base, abs)
    .split(path.sep)
    .some((part) => part.startsWith("."));

/**
 * `search` (`SEARCH_PROTOCOL`): every file it reaches passes `read`'s checks. It stays inside `root` by real path,
 * follows a link only to a file inside it and never into a folder, and leaves out hidden files and folders below the
 * start, files named like a key, a token or an env file (`isSecretRead`, as run_code's commands and Claude Code's Read
 * refuse them), files over `read`'s limit and binary files.
 */
export async function searchFiles(o: SearchOptions): Promise<{ hits: FileMatch[]; truncated: boolean }> {
  const source = o.regex ? o.pattern : escapeRe(o.pattern);
  const flags = o.caseInsensitive ? "i" : "";
  try {
    new RegExp(source, flags);
  } catch (error) {
    throw new RunnerError("bad_request", `The pattern isn't a valid regular expression: ${(error as Error).message}`);
  }
  const named = o.glob?.trim() ? globRe(o.glob.trim()) : null;
  const deadline = Date.now() + (o.budgetMs ?? SEARCH_BUDGET_MS);
  const hits: FileMatch[] = [];
  let matches = 0;
  let truncated = false;
  const worker = new Worker(MATCHER, { eval: true, workerData: { source, flags } });
  /** The matching lines' indexes, or null when the budget ran out first. */
  const match = async (lines: string[], max: number): Promise<number[] | null> => {
    const out = new AbortController();
    const timer = setTimeout(() => out.abort(), Math.max(0, deadline - Date.now()));
    worker.postMessage({ lines: lines.map((l) => l.slice(0, MATCH_CHARS)), max });
    try {
      // Node's Worker is an EventEmitter; the typings this build resolves don't say so.
      const [found] = await once(worker as unknown as EventEmitter, "message", { signal: out.signal });
      return found as number[];
    } catch (error) {
      if (out.signal.aborted) return null;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };

  /** False when the search is over (the cap or the budget). */
  const searchFile = async (abs: string, shown: string): Promise<boolean> => {
    if (o.skip?.(abs)) return true;
    const st = await stat(abs).catch(() => null);
    if (!st?.isFile() || st.size > MAX_INLINE_FILE_BYTES) return true;
    const data = await readFile(abs).catch(() => null);
    if (!data || data.byteLength > MAX_INLINE_FILE_BYTES || data.subarray(0, BINARY_PROBE).includes(0)) return true;
    const lines = data.toString("utf8").split(/\r?\n/);
    const left = o.maxResults - matches;
    const found = await match(lines, left + 1);
    if (found === null) {
      truncated = true;
      return false;
    }
    if (found.length > left) truncated = true;
    const matched = new Set(found.slice(0, left));
    let shownTo = -1;
    for (const i of matched) {
      const last = Math.min(lines.length - 1, i + o.contextLines);
      for (let j = Math.max(shownTo + 1, i - o.contextLines); j <= last; j++) {
        // Redacted whole before it is cut, so no part of a saved value is left at the cut.
        const line = o.redact ? o.redact(lines[j] ?? "") : (lines[j] ?? "");
        hits.push({
          path: shown,
          line: j + 1,
          text: line.length > SHOWN_CHARS ? `${line.slice(0, SHOWN_CHARS)}…` : line,
          ...(matched.has(j) ? {} : { context: true as const }),
        });
      }
      shownTo = Math.max(shownTo, last);
    }
    matches += matched.size;
    return !truncated;
  };

  const walk = async (dir: string, rel: string): Promise<boolean> => {
    let items: Dirent[];
    try {
      items = await readdir(dir, { withFileTypes: true });
    } catch {
      return true; // a folder it can't read: left out
    }
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const item of items) {
      if (Date.now() >= deadline) {
        truncated = true;
        return false;
      }
      if (item.name.startsWith(".")) continue;
      const abs = path.join(dir, item.name);
      const shown = rel ? `${rel.replace(/\/+$/, "")}/${item.name}` : item.name;
      if (isSecretRead(slashed(path.relative(o.root, abs)))) continue;
      if (item.isDirectory()) {
        if (SKIPPED_DIRS.has(item.name)) continue;
        if (!(await walk(abs, shown))) return false;
        continue;
      }
      let real = abs;
      if (item.isSymbolicLink()) {
        const target = await realpath(abs).catch(() => null);
        if (!target || !isInside(o.root, target)) continue;
        if (hiddenUnder(isInside(o.start.abs, target) ? o.start.abs : o.root, target)) continue;
        if (isSecretRead(slashed(path.relative(o.root, target)))) continue;
        real = target;
      } else if (!item.isFile()) {
        continue;
      }
      if (named && !named.test(item.name)) continue;
      if (!(await searchFile(real, shown))) return false;
    }
    return true;
  };

  try {
    const st = await stat(o.start.abs);
    if (st.isDirectory()) await walk(o.start.abs, o.start.rel);
    else if (!named || named.test(path.basename(o.start.abs))) await searchFile(o.start.abs, o.start.rel);
  } finally {
    await worker.terminate();
  }
  return { hits, truncated };
}
