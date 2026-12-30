/**
 * Where a command plainly sends the Vault keys it was given (ADR 0353): the hosts its own text names in the very call
 * that carries the key. Never a guess: a key whose address the text doesn't tell is absent, and nothing changes for it.
 */
import { siteDomain } from "@agenteschat/adapters/site-domain";

/** Stands in a URL for a part only known when the command runs. */
const UNKNOWN = "zunknownz";
const MAX_URL = 2048;
const URL_START = /^[a-z][a-z0-9+.-]{0,20}:\/\//i;

/** An address no other network reaches. */
const LOCAL_IP = /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;
const LOCAL_IP6 = /^\[(?:::1?\]|f[cd]|fe[89ab])/;

/**
 * The address a host belongs to: its site (`api.example.com` and `uploads.example.com` are both `example.com`), or the
 * host itself when it has none (an IP address, a public suffix's own host such as `s3.amazonaws.com`). Null for what is
 * none on the internet: `localhost`, a private address, a local name.
 */
export function keyAddressOf(host: string): string | null {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return LOCAL_IP.test(host) ? null : host;
  if (host.startsWith("[")) return LOCAL_IP6.test(host) ? null : host;
  // No site has an underscore in its own name, but a host under one may.
  const site = siteDomain(host.replaceAll("_", "-"));
  if (site) return host.endsWith(site) ? site : host;
  const under = `x.${host}`;
  return host.includes(".") && siteDomain(under) === under ? host : null;
}

/** The host a URL in code goes to, when the text says it whole and it is on the internet. */
function hostIn(url: string): string | null {
  const known = url.slice(0, MAX_URL).replace(/\$\{[^{}]*\}|\$\([^()]*\)|\$\w+|\{[^{}]*\}|%[sd]/g, UNKNOWN);
  try {
    const host = new URL(known.replace(URL_START, "http://")).hostname.replace(/\.$/, "");
    return !host.includes(UNKNOWN) && keyAddressOf(host) ? host : null;
  } catch {
    return null;
  }
}

/** The keys sought, the hosts each was found going to, and the characters still read. */
interface Reading {
  names: string[];
  sent: Map<string, Set<string>>;
  left: number;
}

/**
 * What is read in all, a text read again counted again. It counts characters, so what reads them must go over each only
 * once: no pattern here may look through the same text again from every place it could start.
 */
const MAX_READ = 5_000_000;

/** Past the budget the reading stops, its keys' addresses not told: a text made to be slow holds nothing else up. */
function spend(r: Reading, chars: number) {
  r.left -= chars + 20;
  if (r.left < 0) throw new RangeError("too much to read");
}

function send(r: Reading, names: string[], url: string) {
  const host = names.length > 0 ? hostIn(url) : null;
  if (host) for (const name of names) r.sent.set(name, (r.sent.get(name) ?? new Set()).add(host));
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
  /** Where the word being read goes: a redirect's file, or the text of `<<<`. */
  let into: "words" | "files" | "heredoc" = "words";
  const heredocs: { end: string; tabs: boolean; of: Command }[] = [];
  const endWord = () => {
    if (word === null) return;
    if (into === "heredoc") command.heredoc = word;
    else command[into].push(word);
    word = null;
    into = "words";
  };
  const startRedirect = () => {
    // `2>` and `&>`: which output, not a word.
    word = word?.replace(/^\d+$|&$/, "") || null;
    endWord();
    into = "files";
  };
  const endCommand = () => {
    endWord();
    if (command.words.length > 0) pipe.push(command);
    command = { words: [], files: [], heredoc: null };
    into = "words";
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
    } else if (code.startsWith("<<<", i)) {
      endWord();
      into = "heredoc";
      i += 2;
    } else if (code.startsWith("<<", i)) {
      const start = /^<<(-?)\s*(?:(['"])([\w.-]+)\2|\\?([\w.-]+))/.exec(code.slice(i, i + 200));
      if (!start) return null;
      endWord();
      heredocs.push({ end: start[3] ?? start[4] ?? "", tabs: start[1] === "-", of: command });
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

/** A program that goes to an address among its words; any other may only print or keep one. */
const DIALS = /^(?:.*\/)?(?:git|psql|pg_\w+|mysql|redis-cli|mongo\w*|websocat|wscat|ffmpeg)$/;

/** The variables a text reads. */
const variablesIn = (text: string) => [...text.matchAll(/\$\{?(\w+)/g)].map((m) => m[1] ?? "");

/** A word without the commands inside it that make a request of their own: what they leave is an answer, not a key. */
function withoutRequests(word: string): string {
  let left = "";
  let from = 0;
  for (const s of substitutions(word)) {
    const at = word.indexOf(s, from);
    left += word.slice(from, /:\/\/|\b(?:curl|wget)\b/.test(s) ? at : at + s.length);
    from = at + s.length;
  }
  return left + word.slice(from);
}

function shell(code: string, r: Reading, depth = 0, outer: ReadonlyMap<string, string | null> = new Map()): void {
  spend(r, code.length + outer.size);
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
  const held = new Map(r.names.map((name) => [name, new Set([name])]));
  for (const [variable, value] of values)
    if (value !== null && !/\$\(|`/.test(value)) {
      spend(r, value.length);
      const reads = variablesIn(value);
      for (const vars of held.values()) if (reads.some((v) => vars.has(v))) vars.add(variable);
    }
  const carried = (text: string) => {
    spend(r, text.length);
    const reads = variablesIn(withoutRequests(text));
    return r.names.filter((name) => reads.some((v) => held.get(name)?.has(v)));
  };
  const resolved = (word: string) => {
    const [whole = "", name = ""] = /^\$\{?(\w+)\}?/.exec(word) ?? [];
    const value = values.get(name);
    return value && URL_START.test(value) ? value.slice(0, MAX_URL) + word.slice(whole.length) : word;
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
      const everything = words.length === 1 && /^(?:env|printenv)$/.test(words[0] ?? "");
      const said = heredoc && !run ? carried(heredoc) : [];
      // curl's `--next` starts a request of its own.
      const requests: string[][] = [[]];
      for (const [i, word] of words.entries())
        if (fetcher >= 0 && i > fetcher && /^(?:--next|-:)$/.test(word)) requests.push([]);
        else requests.at(-1)?.push(word);
      for (const [n, request] of requests.entries()) {
        const targets = (fetcher < 0 ? [] : request.slice(n === 0 ? fetcher + 1 : 0)).flatMap((word, i, rest) => {
          if (word.startsWith("--url=")) return [word.slice("--url=".length)];
          const before = rest[i - 1] ?? "";
          if (word.startsWith("-") || short?.test(before) || LONG_VALUE.test(before)) return [];
          const url = resolved(word);
          if (URL_START.test(url)) return [url];
          // Right after a long option a bare name may be its file (`--dump-header notes.md`): not told.
          const alone = !before.startsWith("--") || before.includes("=") || before === "--url";
          return alone && BARE_HOST.test(url) ? [`http://${url}`] : [];
        });
        const has = new Set(everything ? r.names : [...said, ...request.flatMap(carried)]);
        const carrying = r.names.filter((name) => has.has(name) || piped.has(name));
        for (const url of targets) send(r, carrying, url);
        for (const name of r.names) {
          if (targets.length > 0) piped.delete(name);
          else if (has.has(name)) piped.add(name);
        }
      }
      if (words.some((w) => DIALS.test(w)))
        for (const word of words) if (URL_START.test(resolved(word))) send(r, carried(word), resolved(word));
    }
  }
}

// ── Python and JavaScript ─────────────────────────────────────────────────────

/** Where the string that opens at `from` ends: with its line when nothing closes it there, as an apostrophe in a comment. */
function stringEnd(r: Reading, code: string, from: number): number {
  const c = code[from] ?? "";
  const quote = c !== "`" && code.startsWith(c.repeat(3), from) ? c.repeat(3) : c;
  const inLine = quote.length === 1 && c !== "`";
  let end = from + quote.length;
  while (end < code.length && !code.startsWith(quote, end) && !(inLine && code[end] === "\n"))
    end += code[end] === "\\" ? 2 : 1;
  spend(r, end - from);
  return inLine && code[end] === "\n" ? end - 1 : end + quote.length - 1;
}

/** Where the bracket at `from` closes, strings skipped (-1 when it doesn't), and the commas between what it holds. */
function bracketClose(r: Reading, code: string, from: number, commas: number[] = []): number {
  let depth = 0;
  let i = from;
  for (; i < code.length; i++) {
    const c = code[i] ?? "";
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth === 0) break;
    else if (c === "," && depth === 1) commas.push(i);
    else if ("\"'`".includes(c)) i = stringEnd(r, code, i);
  }
  spend(r, i - from);
  return i < code.length ? i : -1;
}

/** The environment read for `name`. */
const envRead = (name: string) =>
  [
    String.raw`(?:os\.environ(?:\.get\(|\[)|os\.getenv\(|(?:process|Bun)\.env\[)\s*["']${name}["']\s*[,\])]`,
    String.raw`(?:process|Bun)\.env\.${name}\b`,
    String.raw`\$\{?${name}\b`,
  ].join("|");
/** The environment handed over whole: every key in it. */
const WHOLE_ENV = /(?:os\.environ|(?:process|Bun)\.env)(?!\s*[.[\w])/;

const ASSIGNED =
  /(?:^|;)[ \t]*(?:export\s+)?(?:const\s+|let\s+|var\s+)?([A-Za-z_$][\w$]*)[ \t]*(?::[^=\n\r\u2028\u2029;]+)?=(?![=>])[ \t]*/gm;
/** What a loop sets, once for each it goes over. */
const LOOPED = /\bfor\b([^\n;:]{0,80}?)\s(?:in|of)\s/g;
const URL_TEXT = new RegExp(String.raw`^[fr]{0,2}["'\x60]([a-z][a-z0-9+.-]{0,20}:\/\/[^"'\x60\s]{0,${MAX_URL}})`, "i");
/** A name read as a value: `headers=…` and `headers: …` only name an argument. */
const NAMES = /(?<![\w$."'])[A-Za-z_$][\w$]*(?![\w$"'])(?!\s*[=:](?!=))/g;
/** The names a text reads: a string's words are none, only what it takes in (`f"Bearer {key}"`). */
function namesIn(r: Reading, text: string): string[] {
  spend(r, text.length);
  let read = "";
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (!"\"'`".includes(text[i] ?? "")) continue;
    const prefix = /[fr]*$/i.exec(text.slice(Math.max(from, i - 2), i))?.[0] ?? "";
    const end = stringEnd(r, text, i);
    read += `${text.slice(from, i - prefix.length)} `;
    if (text[i] === "`" || /f/i.test(prefix)) {
      const said = text.slice(i, end + 1);
      // Cut at its last `}`: an open one with none ahead would be looked for to the end, each time.
      read += `${(said.slice(0, said.lastIndexOf("}") + 1).match(/\{[^}]*\}/g) ?? []).join(" ")} `;
    }
    i = end;
    from = end + 1;
  }
  return (read + text.slice(from)).replaceAll("...", " ").match(NAMES) ?? [];
}
/** The functions that make a request, by their own name; any other may take an address as data. */
const REQUEST =
  "(?:get|post|put|patch|delete|head|options|request|stream|fetch|urlopen|Request|axios|got|ky|WebSocket|ws_connect|create_connection)";
const IS_REQUEST = new RegExp(`^${REQUEST}$`);
/** What a request goes to when that is a name, or starts with one. */
const DIALED = new RegExp(
  String.raw`(?:\b(def|function)\s+|(?<![\w$]))${REQUEST}\((?=\s*(?:["'][A-Z]+["']\s*,\s*)?(?:url\s*=\s*)?f?["'\x60]?(?:\$?\{)?([A-Za-z_$][\w$]*))`,
  "g",
);
const CALL = /(?<![\w$])([A-Za-z_$][\w$]*)\(/g;
const FUNCTION = /\b(?:def|function)\s+([\w$]+)\s*\(([^()]*)/g;
/** The names of a function's first arguments, in their order. */
const namesOf = (list: string) => list.split(",", 30).map((argument) => /[\w$]+/.exec(argument)?.[0] ?? "");
/** What keeps values by a name, which may be an address, though its `get` reads like a request's. */
const KEEPS = /^(?:\{|dict\(|new (?:Weak)?Map\b)/;

function script(code: string, r: Reading): void {
  spend(r, code.length);
  const plain = code.replace(/^[ \t]*(?:#|\/\/).*$/gm, "");
  // A variable set once is what it was set to; set again, it may hold anything.
  const values = new Map<string, string | null>();
  for (const m of plain.matchAll(ASSIGNED)) {
    const from = m.index + m[0].length;
    let end = from;
    while (end < plain.length && !"\n;".includes(plain[end] ?? "")) {
      const c = plain[end] ?? "";
      const close = "([{".includes(c)
        ? bracketClose(r, plain, end)
        : "\"'`".includes(c)
          ? stringEnd(r, plain, end)
          : end;
      if (close < 0) break;
      end = close + 1;
    }
    spend(r, end - from);
    const name = m[1] ?? "";
    values.set(name, values.has(name) ? null : plain.slice(from, end));
  }
  for (const [, set = ""] of plain.matchAll(LOOPED))
    for (const name of set.match(/[\w$]+/g) ?? []) values.set(name, null);
  /** The names a text reads, with those their own values read. */
  const reachedBy = (text: string) => {
    const reached = new Set(namesIn(r, text));
    for (const name of reached) for (const next of namesIn(r, values.get(name) ?? "")) reached.add(next);
    return reached;
  };
  // The code's own functions, with their arguments: one makes a request when that is what a request in it goes to.
  const own = new Map([...plain.matchAll(FUNCTION)].map((m) => [m[1], namesOf(m[2] ?? "")]));
  for (const [name, value] of values)
    if (value && /^[^=]*=>/.test(value))
      own.set(name, namesOf(value.slice(0, value.indexOf("=>")).replace(/^async\b/, "")));
  /** What a request to each name is made with. */
  const dialed = new Map<string, Set<string>>();
  for (const m of own.size > 0 ? plain.matchAll(DIALED) : []) {
    const [open, name = ""] = [m.index + m[0].length - 1, m[2]];
    const close = m[1] ? -1 : bracketClose(r, plain, open);
    if (close < 0) continue;
    const reached = dialed.get(name) ?? new Set();
    dialed.set(name, reached);
    for (const other of reachedBy(plain.slice(open, close + 1))) reached.add(other);
  }
  /** The address an argument is, written there or in a variable. */
  const addressIn = (argument = "") => {
    const text = argument.trim().replace(/^new URL\(\s*/, "");
    const name = /^f?["'`]?(?:\$?\{)?([A-Za-z_$][\w$]*)/.exec(text)?.[1] ?? "";
    return (URL_TEXT.exec(text) ?? URL_TEXT.exec(values.get(name) ?? ""))?.[1];
  };
  const calls = [...plain.matchAll(CALL)].flatMap((m) => {
    const name = m[1] ?? "";
    const before = plain.slice(Math.max(0, m.index - 40), m.index);
    const takes = /(?:^|[^.]|\b(?:self|this)\.)$/.test(before) ? own.get(name) : undefined;
    const reached = takes && dialed.get(takes[0] ?? "");
    const of = /([\w$]+)\.$/.exec(before)?.[1] ?? "";
    const request = IS_REQUEST.test(name) && !/cache$/i.test(of) && !KEEPS.test(values.get(of) ?? "");
    if (takes ? !reached : !request) return [];
    const open = m.index + m[0].length - 1;
    const commas: number[] = [];
    const close = bracketClose(r, plain, open, commas);
    if (close < 0) return [];
    const given = [...commas, close].map((end, i) => plain.slice((commas[i - 1] ?? open) + 1, end).trim());
    const named = given.find((a) => /^url\s*=/.test(a))?.replace(/^url\s*=/, "");
    // `request("POST", url)`: the method goes first.
    const second = /^(?:request|stream)$/.test(name) ? addressIn(given[1]) : undefined;
    const url = addressIn(named ?? given[0]) ?? second;
    if (!url) return [];
    if (!takes || !reached) return [{ url, said: plain.slice(open, close + 1) }];
    // The code's own function may take a key for another request of its own: only what this one is made with.
    const goes = given.filter((argument, i) => {
      const to = /^([\w$]+)\s*=(?!=)/.exec(argument)?.[1] ?? takes[i] ?? "";
      return !takes.includes(to) || reached.has(to);
    });
    return [{ url, said: goes.join(", ") }];
  });
  if (calls.length === 0) return;
  const carriers = r.names.map((name) => {
    const [read, reads] = [new RegExp(envRead(name)), new RegExp(envRead(name), "g")];
    const held = new Set<string>();
    const carries = (text: string) => read.test(text) || namesIn(r, text).some((v) => held.has(v));
    for (const [variable, value] of values) {
      spend(r, value?.length ?? 0);
      // What a call makes of a key is an answer, or something the text doesn't tell.
      const rest = value?.replace(reads, "").replace(/\.(?:strip|trim)\(\)/g, "");
      if (value && !/[\w\])]\s*\(/.test(rest ?? "") && carries(value)) held.add(variable);
    }
    return { name, carries };
  });
  for (const { url, said } of calls) {
    const whole = WHOLE_ENV.test(said);
    send(
      r,
      carriers.filter(({ carries }) => whole || carries(said)).map(({ name }) => name),
      url,
    );
  }
}

/** The hosts a `run_code` command plainly sends each of these keys to, by the key's name; one it can't tell is absent. */
export function keyHostsIn(code: string, language: string, names: string[]): Map<string, Set<string>> {
  const r: Reading = { names, sent: new Map(), left: MAX_READ };
  if (names.length === 0 || code.length > MAX_CODE) return r.sent;
  try {
    if (language === "bash") shell(code, r);
    else script(code, r);
  } catch {
    // Brackets nested past the stack, or a text past the budget: not told.
    r.sent.clear();
  }
  return r.sent;
}
