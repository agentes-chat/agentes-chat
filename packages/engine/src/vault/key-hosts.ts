/**
 * Where a command plainly sends the Vault keys it was given (ADR 0353): the hosts its own text names in the very call
 * that carries the key. Never a guess: a key whose address the text doesn't tell is absent, and nothing changes for it.
 */
import { siteDomain } from "@agenteschat/adapters/site-domain";
import { escapeRegExp } from "../format";

/** Stands in a URL for a part only known when the command runs. */
const UNKNOWN = "zunknownz";
const URL_START = /^[a-z][a-z0-9+.-]*:\/\//i;

/** An IPv4 address no other network reaches. */
const LOCAL_IP = /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;

/**
 * The address a host belongs to: its site (`api.example.com` and `uploads.example.com` are both `example.com`), or a
 * public IPv4 address itself. Null for what is none on the internet: `localhost`, a private address, a local name.
 */
export function keyAddressOf(host: string): string | null {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return LOCAL_IP.test(host) ? null : host;
  return siteDomain(host);
}

/** The host a URL in code goes to, when the text says it whole and it is on the internet. */
function hostIn(url: string): string | null {
  const known = url.slice(0, 2048).replace(/\$\{[^}]*\}|\$\([^)]*\)|\$\w+|\{[^}]*\}|%[sd]/g, UNKNOWN);
  try {
    const host = new URL(known.replace(URL_START, "http://")).hostname.replace(/\.$/, "");
    return !host.includes(UNKNOWN) && keyAddressOf(host) ? host : null;
  } catch {
    return null;
  }
}

/** The keys sought, and the hosts each was found going to. */
interface Reading {
  names: string[];
  sent: Map<string, Set<string>>;
}

function send(r: Reading, name: string, url: string) {
  const host = hostIn(url);
  if (host) r.sent.set(name, (r.sent.get(name) ?? new Set()).add(host));
}

type Reader = (code: string, r: Reading, depth: number) => void;

/** Code inside code read at most this deep, and the longest text read: past either, its keys' addresses aren't told. */
const MAX_DEPTH = 8;
const MAX_CODE = 100_000;

// ── Shell ─────────────────────────────────────────────────────────────────────

interface Command {
  words: string[];
  /** The files its redirects name, which are never where a request goes. */
  files: string[];
  heredoc: string | null;
}

/** Where the quote or bracket at `from` closes, those inside it skipped; -1 when it doesn't. */
function shellClose(text: string, from: number): number {
  const open = text[from] ?? "";
  const close = open === "(" ? ")" : open === "{" ? "}" : open;
  for (let i = from + 1; i < text.length; i++) {
    const c = text[i] ?? "";
    if (c === close) return i;
    if (open === "'") continue;
    let inner = -1;
    if (c === "\\") i++;
    else if (c === "$" && "({".includes(text[i + 1] ?? " ")) inner = i + 1;
    else if (open === "(" && "\"'`(".includes(c)) inner = i;
    if (inner >= 0) {
      i = shellClose(text, inner);
      if (i < 0) return -1;
    }
  }
  return -1;
}

/** What `$(…)`, `<(…)`, `>(…)` and backticks in a text run. */
function substitutions(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "`" || /^[$<>]\($/.test(text.slice(i, i + 2))) {
      const from = text[i] === "`" ? i : i + 1;
      const end = shellClose(text, from);
      if (end < 0) break;
      out.push(text.slice(from + 1, end));
      i = end;
    }
  }
  return out;
}

/** A script's pipelines, each command as its words without their quotes; null when the text doesn't read as one. */
function pipelines(code: string): { pipes: Command[][]; inner: string[] } | null {
  const pipes: Command[][] = [];
  const inner: string[] = [];
  let pipe: Command[] = [];
  let command: Command = { words: [], files: [], heredoc: null };
  let word: string | null = null;
  let redirected = false;
  const heredocs: { end: string; tabs: boolean; of: Command }[] = [];
  const endWord = () => {
    if (word === null) return;
    (redirected ? command.files : command.words).push(word);
    word = null;
    redirected = false;
  };
  const startRedirect = () => {
    // `2>` and `&>`: which output, not a word.
    word = word?.replace(/^\d+$|&$/, "") || null;
    endWord();
    redirected = true;
  };
  const endCommand = () => {
    endWord();
    if (command.words.length > 0) pipe.push(command);
    command = { words: [], files: [], heredoc: null };
    redirected = false;
  };
  const endPipe = () => {
    endCommand();
    if (pipe.length > 0) pipes.push(pipe);
    pipe = [];
  };
  for (let i = 0; i < code.length; i++) {
    const c = code[i] ?? "";
    if (c === "\\") {
      i++;
      if (code[i] !== "\n") word = (word ?? "") + (code[i] ?? "");
    } else if ("'\"`".includes(c) || (c === "$" && code[i + 1] === "{") || ("$<>".includes(c) && code[i + 1] === "(")) {
      const end = shellClose(code, "$<>".includes(c) ? i + 1 : i);
      if (end < 0) return null;
      const quoted = c === "'" || c === '"';
      const text = quoted ? code.slice(i + 1, end) : code.slice(i, end + 1);
      if (c !== "'") inner.push(...substitutions(text));
      word = (word ?? "") + (c === '"' ? text.replace(/\\(["\\$`])|\\\n/g, "$1") : text);
      i = end;
    } else if (c === "#" && word === null) {
      const end = code.indexOf("\n", i);
      if (end < 0) break;
      i = end - 1;
    } else if (code.startsWith("<<", i) && code[i + 2] !== "<") {
      const start = /^<<(-?)\s*(['"]?)([\w.-]+)\2/.exec(code.slice(i, i + 200));
      if (!start) return null;
      endWord();
      heredocs.push({ end: start[3] ?? "", tabs: start[1] === "-", of: command });
      i += start[0].length - 1;
    } else if (c === "\n") {
      endPipe();
      for (const doc of heredocs.splice(0)) {
        const lines: string[] = [];
        for (;;) {
          const from = i + 1;
          if (from >= code.length) return null;
          const at = code.indexOf("\n", from);
          i = at < 0 ? code.length : at;
          const line = code.slice(from, i);
          if ((doc.tabs ? line.replace(/^\t+/, "") : line) === doc.end) break;
          lines.push(line);
        }
        doc.of.heredoc = lines.join("\n");
      }
    } else if (c === ";" || (c === "&" && code[i - 1] !== ">" && code[i + 1] !== ">")) endPipe();
    else if (code.startsWith("||", i)) {
      endPipe();
      i++;
    } else if (c === "|") endCommand();
    else if (/[\s()]/.test(c)) endWord();
    else if ((c === ">" || c === "<") && code[i + 1] !== "<") {
      startRedirect();
      if (">&|".includes(code[i + 1] ?? " ")) i++;
    } else word = (word ?? "") + c;
  }
  if (heredocs.length > 0) return null;
  endPipe();
  return { pipes, inner };
}

const FETCHER = /^(?:.*\/)?(?:curl|wget|https?|xh)$/;
/** An option of one letter that takes the next word: the first letter of the cluster that takes a value ends it. */
const takesNext = (letters: string) => new RegExp(`^-[^-${letters}]*[${letters}]$`);
const SHORT_VALUE: [program: RegExp, option: RegExp][] = [
  [/curl$/, takesNext("AbcCdDeEFHKmoPQrtTuUwxXyYz")],
  [/wget$/, takesNext("aABDeiIloOPQRtTUwX")],
  [/(?:https?|xh)$/, takesNext("aAops")],
];
/** The long options whose value may be written as an address, which is never where the request goes. */
const LONG_VALUE =
  /^--(?:data(?:-raw|-binary|-urlencode|-ascii)?|json|header|output|form(?:-string)?|url-query|variable|user-agent|referer|cookie|proxy(?:-header|1\.0)?|preproxy|socks\w+(?:-hostname)?|doh-url|ipfs-gateway|write-out|config|upload-file|base|execute|post-data|body-data)$/;
const BARE_HOST = /^[\w-]+(?:\.[\w-]+)+(?:[:/?].*)?$/;

/** A program that runs code given in the command, and a file of code, each with what reads it. */
const RUNS: [program: RegExp, file: RegExp, reader: Reader][] = [
  [/^(?:.*\/)?python[\d.]*$/, /\.py$/, (code, r) => script(code, r)],
  [/^(?:.*\/)?(?:node|bun|deno|tsx)$/, /\.[cm]?[jt]s$/, (code, r) => script(code, r)],
  [/^(?:.*\/)?(?:ba|z|da)?sh$/, /\.sh$/, (code, r, depth) => shell(code, r, depth)],
];

const shellReads = (text: string, name: string) => new RegExp(`\\$(?:${name}\\b|\\{${name}\\b)`).test(text);

/** A word without the commands inside it that make a request of their own: what they leave is an answer, not a key. */
const withoutRequests = (word: string) =>
  substitutions(word).reduce((left, s) => (/:\/\/|\b(?:curl|wget)\b/.test(s) ? left.replace(s, "") : left), word);

function shell(code: string, r: Reading, depth = 0, outer: ReadonlyMap<string, string | null> = new Map()): void {
  const read = depth > MAX_DEPTH ? null : pipelines(code);
  if (!read) return;

  // A variable set once is what it was set to: an address, or a key under another name.
  const values = new Map(outer);
  for (const { words } of read.pipes.flat())
    for (const word of words) {
      const [, name, value] = /^(\w+)=([\s\S]*)$/.exec(word) ?? [];
      if (name) values.set(name, values.has(name) ? null : (value ?? ""));
    }
  for (const text of read.inner) shell(text, r, depth + 1, values);
  const held = new Map(r.names.map((name) => [name, [name]]));
  for (const [variable, value] of values)
    if (value !== null && !/\$\(|`/.test(value))
      for (const vars of held.values()) if (vars.some((v) => shellReads(value, v))) vars.push(variable);
  const carries = (text: string, name: string) => {
    const own = withoutRequests(text);
    return (held.get(name) ?? []).some((v) => shellReads(own, v));
  };
  const resolved = (word: string) => {
    const [whole = "", name = ""] = /^\$\{?(\w+)\}?/.exec(word) ?? [];
    const value = values.get(name);
    return value && URL_START.test(value) ? value + word.slice(whole.length) : word;
  };

  for (const pipe of read.pipes) {
    /** Keys an earlier command of the pipeline hands on, before any request took them. */
    const piped = new Set<string>();
    for (const { words, files, heredoc } of pipe) {
      const run = RUNS.find(([program]) => words.some((w) => program.test(w)));
      const written = RUNS.find(([, file]) => [...words, ...files].some((w) => file.test(w)));
      const inline = words[words.findIndex((w) => /^-l?[ce]$/.test(w)) + 1];
      if (run && inline && inline !== words[0]) run[2](inline, r, depth + 1);
      if (heredoc) (run ?? written)?.[2](heredoc, r, depth + 1);

      const fetcher = words.findIndex((w) => FETCHER.test(w));
      const [, short] = SHORT_VALUE.find(([program]) => program.test(words[fetcher] ?? "")) ?? [];
      const targets = (fetcher < 0 ? [] : words.slice(fetcher + 1)).flatMap((word, i, rest) => {
        if (word.startsWith("--url=")) return [word.slice("--url=".length)];
        const before = rest[i - 1] ?? "";
        if (word.startsWith("-") || short?.test(before) || LONG_VALUE.test(before)) return [];
        const url = resolved(word);
        if (URL_START.test(url)) return [url];
        // Right after a long option a bare name may be its file (`--dump-header notes.md`): not told.
        const alone = !before.startsWith("--") || before.includes("=") || before === "--url";
        return alone && BARE_HOST.test(url) ? [`http://${url}`] : [];
      });
      const everything = words.length === 1 && /^(?:env|printenv)$/.test(words[0] ?? "");
      const said = heredoc && !run ? [...words, heredoc] : words;
      for (const name of r.names) {
        const has = everything || said.some((text) => carries(text, name));
        if (has || piped.has(name)) for (const url of targets) send(r, name, url);
        // An address that holds the key itself, whatever program takes it.
        for (const word of words)
          if (carries(word, name) && URL_START.test(resolved(word))) send(r, name, resolved(word));
        if (targets.length > 0) piped.delete(name);
        else if (has) piped.add(name);
      }
    }
  }
}

// ── Python and JavaScript ─────────────────────────────────────────────────────

/** Where the string that opens at `from` ends; past the text when it doesn't. */
function stringEnd(code: string, from: number): number {
  const c = code[from] ?? "";
  const quote = c !== "`" && code.startsWith(c.repeat(3), from) ? c.repeat(3) : c;
  let end = from + quote.length;
  while (end < code.length && !code.startsWith(quote, end)) end += code[end] === "\\" ? 2 : 1;
  return end + quote.length - 1;
}

/** Where the bracket at `from` closes, strings skipped; -1 when it doesn't. */
function bracketClose(code: string, from: number): number {
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    const c = code[i] ?? "";
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth === 0) return i;
    else if ("\"'`".includes(c)) i = stringEnd(code, i);
  }
  return -1;
}

/** The environment read for `name`. */
const envRead = (name: string) =>
  [
    String.raw`(?:os\.environ(?:\.get\(|\[)|os\.getenv\(|(?:process|Bun)\.env\[)\s*["']${name}["'](?:\s*,[^)\]]*)?\s*[\])]`,
    String.raw`(?:process|Bun)\.env\.${name}\b`,
    String.raw`\$\{?${name}\b`,
  ].join("|");
/** The environment handed over whole: every key in it. */
const WHOLE_ENV = /(?:os\.environ|(?:process|Bun)\.env)(?!\s*[.[\w])/;

const ASSIGNED =
  /(?:^|;)[ \t]*(?:export\s+)?(?:const\s+|let\s+|var\s+)?([A-Za-z_$][\w$]*)[ \t]*(?::[^=\n]+)?=(?![=>])[ \t]*/gm;
const URL_TEXT = /^[fr]?["'`]([a-z][a-z0-9+.-]*:\/\/[^"'`\s]*)["'`]/i;
/** A call whose first argument is an address, written there or in a variable. */
const CALL =
  /(?<![\w$.])[\w$.]+\((?=\s*(?:new URL\(\s*)?(?:[fr]?["'`]([a-z][a-z0-9+.-]*:\/\/[^"'`\s]*)|f?["'`]?(?:\$?\{)?([A-Za-z_$][\w$]*)))/gi;

function script(code: string, r: Reading): void {
  const plain = code.replace(/^\s*(?:#|\/\/).*$/gm, "");
  // A variable set once is what it was set to; set again, it may hold anything.
  const values = new Map<string, string | null>();
  for (const m of plain.matchAll(ASSIGNED)) {
    const from = m.index + m[0].length;
    let end = from;
    while (end < plain.length && !"\n;".includes(plain[end] ?? "")) {
      const c = plain[end] ?? "";
      const close = "([{".includes(c) ? bracketClose(plain, end) : "\"'`".includes(c) ? stringEnd(plain, end) : end;
      if (close < 0) break;
      end = close + 1;
    }
    const name = m[1] ?? "";
    values.set(name, values.has(name) ? null : plain.slice(from, end));
  }
  const calls = [...plain.matchAll(CALL)].flatMap((m) => {
    const url = m[1] ?? URL_TEXT.exec(values.get(m[2] ?? "") ?? "")?.[1];
    if (!url) return [];
    const open = plain.indexOf("(", m.index);
    const close = bracketClose(plain, open);
    return close < 0 ? [] : [{ url, said: plain.slice(open, close + 1) }];
  });
  if (calls.length === 0) return;
  for (const name of r.names) {
    const reads = new RegExp(envRead(name));
    const held: RegExp[] = [];
    const carries = (text: string) => reads.test(text) || held.some((v) => v.test(text));
    for (const [variable, value] of values) {
      // What a call makes of a key is an answer, or something the text doesn't tell.
      const rest = value?.replace(new RegExp(reads, "g"), "").replace(/\.(?:strip|trim)\(\)/g, "");
      if (value && !/[\w\])]\s*\(/.test(rest ?? "") && carries(value))
        // By its own name: `headers=…` and `headers: …` only name an argument.
        held.push(new RegExp(`(?<![\\w$."'])${escapeRegExp(variable)}(?![\\w$"'])(?!\\s*[=:](?!=))`));
    }
    for (const { url, said } of calls) if (WHOLE_ENV.test(said) || carries(said)) send(r, name, url);
  }
}

/** The hosts a `run_code` command plainly sends each of these keys to, by the key's name; one it can't tell is absent. */
export function keyHostsIn(code: string, language: string, names: string[]): Map<string, Set<string>> {
  const r: Reading = { names, sent: new Map() };
  if (names.length === 0 || code.length > MAX_CODE) return r.sent;
  try {
    if (language === "bash") shell(code, r);
    else script(code, r);
  } catch {
    // Brackets nested past the stack: not told.
    r.sent.clear();
  }
  return r.sent;
}
