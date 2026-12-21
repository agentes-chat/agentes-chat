/**
 * The settings map: every settings screen, its cards and their controls, with the path a person clicks and the words
 * that say what each does, as i18n keys (so it reads in all 14 languages). Read from the web app's source: the
 * settings page's sections and an agent page's tabs, the components they render, each `CardHeader`/`Dialog`/`Section`
 * title and each `SettingRow` (its title, hint and the words of its controls). `product_help` searches it, so agents
 * answer "where is…" with the exact path.
 *
 * `bun run settings:map` writes `packages/i18n/src/settings-map.json`; `apps/web/test/settings-map.test.ts` fails
 * when the file is not what this makes, or when a settings row's words can't be read from its source.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { Glob } from "bun";
import { MOVED_SETTINGS_SECTIONS, SETTINGS_SECTIONS, settingsNavModel } from "../apps/web/src/pages/settings-sections";
import { APP_PAGES } from "../packages/client/src/lib/app-pages";
import type { Permission } from "../packages/client/src/lib/permissions";
import { personalSettingsShort } from "../packages/client/src/lib/personal-view";
import { settingsTabs, teamSettings } from "../packages/client/src/lib/settings-nav";
import { en } from "../packages/i18n/src/en";
import type { SettingsMapEntry } from "../packages/i18n/src/settings-map";
import { leaves } from "../packages/i18n/src/tree";

const ROOT = resolve(import.meta.dir, "..");
const WEB = join(ROOT, "apps/web/src");
export const MAP_FILE = join(ROOT, "packages/i18n/src/settings-map.json");

/**
 * Rows whose title is data or a prop, not words of their own: one per device, person, provider… Keyed by file and the
 * title's source. A new row that isn't here and whose title isn't `t("…")` fails the test: give it a key, or list it.
 */
const DATA_ROWS = new Set([
  "components/AccountSettings.tsx {p.name}",
  "components/AgentComputer.tsx {agent.name}",
  'components/ApprovalCover.tsx {dir.memberById.get(c.userId)?.name ?? ""}',
  "components/ConnectorDialog.tsx {name}",
  "components/ConnectorDialog.tsx {view.title}",
  "components/Limits.tsx {membersFullText(t, full.members, full.limit)}",
  'components/MediaSettings.tsx { <> {agent.name} {agent.role && <span className="muted"> · ',
  "components/PeopleUsage.tsx {m.name}",
  "components/PeopleUsage.tsx {r.name}",
  "components/SignInMethods.tsx {provider}",
  "components/SurfaceLink.tsx {surface}",
  "components/devices/BrowserDevice.tsx {agent.name}",
  "components/roles/RolePermissions.tsx {title}",
  "components/roles/RolesSection.tsx {i.title}",
  'components/usage/UsageOverview.tsx {softBreaks(s.name, "@")}',
  "pages/agent/HowItWorks.tsx {line.label}",
  "pages/agent/ToolServersCard.tsx {<code>{server.name}</code>}",
]);

const KEYS = new Set(leaves(en).flatMap(([k, v]) => (typeof v === "string" ? [k] : [])));
const keyOf = (literal: string) => (KEYS.has(literal) ? literal : null);
/** Keys a template like `settings.sounds.group.${group}` can be. */
const keysLike = (template: string) => {
  const re = new RegExp(
    `^${template
      .split(/\$\{[^}]*\}/)
      .map((s) => s.replace(/[.*+?^()|[\]\\]/g, "\\$&"))
      .join("[^.]+")}$`,
  );
  return [...KEYS].filter((k) => re.test(k)).sort();
};

/** A web source's file from an import's specifier: the app's own (`@/`, relative) or the client package's. */
function importedFile(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(WEB, spec.slice(2))
    : spec.startsWith(".")
      ? join(dirname(from), spec)
      : spec.startsWith("@agenteschat/client/")
        ? join(ROOT, "packages/client/src", spec.slice("@agenteschat/client/".length))
        : null;
  if (!base) return null;
  for (const f of [`${base}.tsx`, `${base}.ts`]) {
    try {
      return readFileSync(f, "utf8");
    } catch {}
  }
  return null;
}

/** The string literals of a `const name = [ … ]` in `src`, or in the file it imports `name` from. */
function constArray(name: string, src: string, file: string): string[] | null {
  const own = src.match(new RegExp(`const ${name}\\b[^=]*=\\s*\\[([^\\]]*)\\]`))?.[1];
  if (own) return [...own.matchAll(/"([\w.-]+)"/g)].map((m) => m[1] as string);
  const spec = src.match(new RegExp(`^import (?:type )?\\{[^}]*\\b${name}\\b[^}]*\\} from "([^"]+)"`, "m"))?.[1];
  const other = spec && importedFile(file, spec);
  return other ? constArray(name, other, "") : null;
}

/**
 * The keys a template title can be, from where its one variable comes: `LIST.map((v) =>` over a const array of literals
 * (in the file or imported), or a parameter typed as a union of literals. `before`: the component's source up to the
 * row. Values only known at run time (a server's list): the keys of a family made for it, one with words after the
 * variable (`noticePrefs.category.${c.id}.title`). Else none, so the row is unread: never every key under a prefix,
 * where a card's other words (its toasts, its buttons) would be mapped as settings.
 */
function templateKeys(template: string, before: string, file: string): string[] {
  const holes = [...template.matchAll(/\$\{([^}]*)\}/g)].map((m) => (m[1] as string).trim());
  const hole = holes.length === 1 ? holes[0] : undefined;
  if (!hole) return [];
  const list = /^\w+$/.test(hole)
    ? [...before.matchAll(new RegExp(`(\\w+)\\.map\\(\\(${hole}\\)\\s*=>`, "g"))].at(-1)?.[1]
    : undefined;
  const typed = /^\w+$/.test(hole)
    ? before.match(new RegExp(`\\b${hole}:\\s*("[\\w.-]+"(?:\\s*\\|\\s*"[\\w.-]+")*)`))?.[1]
    : undefined;
  const values = list
    ? constArray(list, files.get(file)?.src ?? before, file)
    : typed
      ? [...typed.matchAll(/"([\w.-]+)"/g)].map((m) => m[1] as string)
      : null;
  const keys = values
    ? values.map((value) => template.replace(/\$\{[^}]*\}/, value))
    : /\}\.\w/.test(template)
      ? keysLike(template)
      : [];
  return keys.filter((k) => keyOf(k) && !NOT_WORDS.test(k));
}

/** Keys that are no words of a setting: an ⓘ's name, a save's failure. */
const NOT_WORDS = /^common\.about$|(?:Failed|Error)$/;

/**
 * Every key an expression's string literals and templates name. A lone variable (`{t(label)}`, `{label}`) is read from
 * its `const` in `body`.
 */
function keysIn(expr: string, body = ""): string[] {
  const lone = expr.match(/^\{\s*(?:t\()?(\w+)\)?\s*\}$/)?.[1];
  const declared = lone && body.match(new RegExp(`const ${lone} = ([^;]+);`))?.[1];
  if (declared) return keysIn(declared);
  const out: string[] = [];
  for (const m of expr.matchAll(/"([\w.-]+)"|`([^`]*)`/g)) {
    if (m[1] && keyOf(m[1])) out.push(m[1]);
    else if (m[2]?.includes("${")) out.push(...keysLike(m[2]));
    else if (m[2] && keyOf(m[2])) out.push(m[2]);
  }
  return [...new Set(out)].filter((k) => !NOT_WORDS.test(k));
}

/** Where a JSX tag that starts at `start` ends (after its `>`), and whether it closes itself. */
function tagEnd(src: string, start: number): { end: number; selfClosing: boolean } {
  let depth = 0;
  let quote = "";
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return { end: i + 1, selfClosing: src[i - 1] === "/" };
  }
  return { end: src.length, selfClosing: true };
}

/** An attribute's value as written (`{…}` or `"…"`), from a tag's source. */
function attr(tag: string, name: string): string | null {
  const at = tag.search(new RegExp(`\\s${name}=[{"]`));
  if (at < 0) return null;
  const from = tag.indexOf("=", at) + 1;
  if (tag[from] === '"') return tag.slice(from, tag.indexOf('"', from + 1) + 1);
  let depth = 0;
  for (let i = from; i < tag.length; i++) {
    if (tag[i] === "{") depth++;
    else if (tag[i] === "}" && --depth === 0) return tag.slice(from, i + 1);
  }
  return null;
}

interface Decl {
  file: string;
  name: string;
  body: string;
}

const files = new Map<string, { src: string; decls: Map<string, Decl>; imports: Map<string, string> }>();

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(WEB, spec.slice(2))
    : spec.startsWith(".")
      ? join(dirname(from), spec)
      : null;
  if (!base) return null;
  for (const f of [`${base}.tsx`, `${base}.ts`, join(base, "index.tsx")]) if (files.has(f)) return f;
  return null;
}

function load() {
  if (files.size) return;
  for (const rel of new Glob("**/*.tsx").scanSync(WEB)) {
    const file = join(WEB, rel);
    const src = readFileSync(file, "utf8");
    const decls = new Map<string, Decl>();
    // A top-level declaration runs to the next one: good enough for components, which never nest.
    const starts = [...src.matchAll(/^(?:export )?(?:default )?(?:async )?(?:function|const|class) (\w+)/gm)];
    starts.forEach((m, i) => {
      const name = m[1] as string;
      decls.set(name, { file, name, body: src.slice(m.index, starts[i + 1]?.index ?? src.length) });
    });
    files.set(file, { src, decls, imports: new Map() });
  }
  for (const [file, f] of files)
    for (const m of f.src.matchAll(/^import (?:type )?\{([^}]*)\} from "([^"]+)"/gm)) {
      const target = resolveImport(file, m[2] as string);
      if (!target) continue;
      for (const part of (m[1] as string).split(",")) {
        const [orig, alias] = part
          .replace(/^\s*type\s+/, "")
          .split(/\s+as\s+/)
          .map((s) => s.trim());
        if (orig) f.imports.set(alias ?? orig, `${target}#${orig}`);
      }
    }
}

const declAt = (ref: string) => {
  const [file, name] = ref.split("#") as [string, string];
  return files.get(file)?.decls.get(name) ?? null;
};
const refOf = (file: string, name: string) => {
  const f = files.get(file);
  if (f?.decls.has(name)) return `${file}#${name}`;
  return f?.imports.get(name) ?? null;
};

const HEADINGS = /^<(CardHeader|CardHead|Dialog|Section)\b/;

/** Where the element whose opening tag `<name …>` ends at `end` closes (after its `</name>`), the same tags nested in it counted. */
function closeOf(body: string, name: string, end: number): number {
  const re = new RegExp(`<${name}\\b|</${name}>`, "g");
  re.lastIndex = end;
  let depth = 1;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (!m[0].startsWith("</")) {
      if (!tagEnd(body, m.index).selfClosing) depth++;
    } else if (--depth === 0) return m.index + m[0].length;
  }
  return body.length;
}

/**
 * The heading (card or dialog title) in force at `pos` of a body, else the one inherited from where it's rendered. A
 * `Section` or `Dialog` closed before `pos` heads nothing after it.
 */
function headingAt(body: string, pos: number, inherited: Heading | undefined): Heading | undefined {
  let found: Heading | undefined;
  for (const m of body.slice(0, pos).matchAll(/<(CardHeader|CardHead|Dialog|Section)\b/g)) {
    const { end, selfClosing } = tagEnd(body, m.index);
    if (!selfClosing && closeOf(body, m[1] as string, end) <= pos) continue;
    const tag = body.slice(m.index, end);
    const title = attr(tag, "title");
    const key = title ? keysIn(title, body)[0] : undefined;
    const hint = keysIn(attr(tag, "subtitle") ?? attr(tag, "hint") ?? "", body).find((k) => k !== key);
    if (key) found = { key, ...(hint ? { hint } : {}) };
  }
  return found ?? inherited;
}

interface Heading {
  key: string;
  hint?: string;
}

interface Screen {
  screen: string;
  path: string[];
  personalPath?: string[];
  may?: Permission[];
  edition?: "cloud" | "selfhost";
  page?: string;
}

/** The components a root file renders for each screen: `{current === "x" && <A />}` and its kin. */
function roots(file: string, variable: string): Map<string, string[]> {
  const f = files.get(file);
  if (!f) throw new Error(`settings map: ${file} is gone`);
  const out = new Map<string, string[]>();
  for (const m of f.src.matchAll(new RegExp(`\\{${variable} === "(\\w+)" && `, "g"))) {
    // The JSX after `&&`: one element, or a parenthesized group.
    let i = m.index + m[0].length;
    let depth = 0;
    let end = i;
    for (; end < f.src.length; end++) {
      const c = f.src[end];
      if (c === "(" || c === "{") depth++;
      else if (c === ")" || c === "}") {
        if (depth === 0) break;
        depth--;
      }
    }
    const names = [...f.src.slice(i, end).matchAll(/<([A-Z]\w*)/g)].map((n) => n[1] as string);
    out.set(m[1] as string, [...(out.get(m[1] as string) ?? []), ...names]);
    i = end;
  }
  return out;
}

const ALL: Permission[] = [
  "read",
  "manage_owners",
  ...(
    readFileSync(join(ROOT, "packages/client/src/lib/permissions.ts"), "utf8")
      .match(/export type RolePermission =([^;]*);/)?.[1]
      ?.match(/"(\w+)"/g) ?? []
  ).map((s) => s.slice(1, -1) as Permission),
];

/** Every settings section, as a team and as a personal workspace show it. */
function settingsScreens(): Map<string, Screen> {
  const t = ((k: string) => k) as never;
  const org = (mode: "team" | "personal", permissions = ALL) =>
    ({ id: "o", mode, permissions }) as unknown as Parameters<typeof settingsNavModel>[1];
  const server = (cloud: boolean) => ({ cloud, surface: true, billingUrl: "https://billing.example.com" }) as never;
  const paths = (mode: "team" | "personal") => {
    const model = settingsNavModel(t, org(mode), server(true));
    const selfhost = settingsNavModel(t, org(mode), server(false));
    const items = [...model.main, ...model.advanced, ...selfhost.main, ...selfhost.advanced];
    const label = new Map(items.map((i) => [i.id as string, i.label]));
    const open = SETTINGS_SECTIONS.map((s) => s.id);
    const short = mode === "team" ? teamSettings(true) : personalSettingsShort();
    const out = new Map<string, string[]>();
    for (const s of open) {
      const entry = items.some((i) => i.id === s)
        ? s
        : (items.find((i) => settingsTabs(i.id, open, short).includes(s))?.id ?? s);
      const entryLabel = label.get(entry) ?? `settings.section.${entry}`;
      out.set(s, entry === s ? [entryLabel] : [entryLabel, `settings.section.${s}`]);
    }
    return out;
  };
  const team = paths("team");
  const personal = paths("personal");
  const screens = new Map<string, Screen>();
  for (const s of SETTINGS_SECTIONS) {
    const cloud = s.allowed(org("team"), server(true));
    const selfhost = s.allowed(org("team"), server(false));
    const may = ALL.filter(
      (p) =>
        p !== "read" &&
        !s.allowed(
          org(
            "team",
            ALL.filter((q) => q !== p),
          ),
          server(cloud),
        ),
    );
    const addresses = [
      s.id,
      ...Object.keys(MOVED_SETTINGS_SECTIONS).filter((k) => MOVED_SETTINGS_SECTIONS[k] === s.id),
    ];
    const page = Object.entries(APP_PAGES).find(([, p]) => addresses.some((a) => p.web === `/settings/${a}`))?.[0];
    const path = team.get(s.id) ?? [];
    const own = personal.get(s.id) ?? [];
    screens.set(s.id, {
      screen: s.id,
      path,
      ...(own.join() !== path.join() ? { personalPath: own } : {}),
      ...(may.length ? { may } : {}),
      ...(cloud && !selfhost
        ? { edition: "cloud" as const }
        : !cloud && selfhost
          ? { edition: "selfhost" as const }
          : {}),
      ...(page ? { page } : {}),
    });
  }
  return screens;
}

/** The map, and the rows whose words it couldn't read (each `file title`). */
export function settingsMap(): { entries: SettingsMapEntry[]; unread: string[] } {
  load();
  const screens = settingsScreens();
  const agentTabs = roots(join(WEB, "pages/AgentPage.tsx"), "view");
  for (const tab of agentTabs.keys())
    screens.set(`agent:${tab}`, { screen: `agent:${tab}`, path: [`agentPage.tabs.${tab}`], page: "agent" });
  const starts: [string, string, string[]][] = [
    ...[...roots(join(WEB, "pages/SettingsPage.tsx"), "current")].map(
      ([s, names]) => [s, join(WEB, "pages/SettingsPage.tsx"), names] as [string, string, string[]],
    ),
    ...[...roots(join(WEB, "pages/SettingsPage.tsx"), "page")].map(
      ([s, names]) => [s, join(WEB, "pages/SettingsPage.tsx"), names] as [string, string, string[]],
    ),
    ...[...agentTabs].map(
      ([tab, names]) => [`agent:${tab}`, join(WEB, "pages/AgentPage.tsx"), names] as [string, string, string[]],
    ),
  ];
  const entries = new Map<string, SettingsMapEntry>();
  const unread = new Set<string>();
  const listed = new Set<string>();
  const add = (e: SettingsMapEntry) => {
    const key = `${e.screen}|${e.card ?? ""}|${e.title ?? ""}`;
    if (!entries.has(key)) entries.set(key, e);
  };
  for (const [screenId, file, names] of starts) {
    const screen = screens.get(screenId);
    if (!screen) continue;
    const { screen: _s, ...where } = screen;
    const seen = new Set<string>();
    const walk = (ref: string, inherited: Heading | undefined) => {
      const decl = declAt(ref);
      if (!decl || seen.has(`${ref}|${inherited?.key}`)) return;
      seen.add(`${ref}|${inherited?.key}`);
      const rel = relative(WEB, decl.file);
      for (const m of decl.body.matchAll(/<([A-Z]\w*)\b/g)) {
        const name = m[1] as string;
        const heading = headingAt(decl.body, m.index, inherited);
        if (HEADINGS.test(m[0]) || name === "SettingRow") {
          const { end, selfClosing } = tagEnd(decl.body, m.index);
          const tag = decl.body.slice(m.index, end);
          if (name !== "SettingRow") {
            const own = headingAt(decl.body, end, undefined);
            if (own && own.key !== inherited?.key)
              add({ screen: screenId, ...pick(where), card: own.key, ...(own.hint ? { hint: own.hint } : {}) });
            continue;
          }
          const title = attr(tag, "title");
          // `t(cond ? "a" : "b")` names one row; a template names one row per value its variable takes.
          const template = title?.match(/`([^`]*\$\{[^`]*)`/)?.[1];
          const titles = template
            ? templateKeys(template, decl.body.slice(0, m.index), decl.file)
            : title
              ? keysIn(title, decl.body)
              : [];
          const rows = template ? titles : titles.slice(0, 1);
          if (!rows.length) {
            const id = `${rel} ${(title ?? "")
              .replace(/\/\/[^\n]*/g, "")
              .replace(/\s+/g, " ")
              .slice(0, 60)}`;
            if (DATA_ROWS.has(id)) listed.add(id);
            else unread.add(id);
            continue;
          }
          const close = selfClosing ? end : decl.body.indexOf("</SettingRow>", end);
          const hint = keysIn(attr(tag, "hint") ?? attr(tag, "sub") ?? "", decl.body).find((k) => !titles.includes(k));
          const choices = keysIn(decl.body.slice(end, close < 0 ? end : close)).filter(
            (k) => !titles.includes(k) && k !== hint,
          );
          for (const row of rows)
            add({
              screen: screenId,
              ...pick(where),
              ...(heading ? { card: heading.key } : {}),
              title: row,
              ...(hint ? { hint } : {}),
              ...(choices.length ? { choices } : {}),
            });
          continue;
        }
        const next = refOf(decl.file, name);
        if (next) walk(next, heading);
      }
    };
    for (const name of names) {
      const ref = refOf(file, name);
      if (ref) walk(ref, undefined);
    }
  }
  // A listed row that's gone is listed for nothing.
  for (const id of DATA_ROWS) if (!listed.has(id)) unread.add(`${id} (in DATA_ROWS, no longer found)`);
  return { entries: [...entries.values()], unread: [...unread].sort() };
}

const pick = ({ path, personalPath, may, edition, page }: Omit<Screen, "screen">) => ({
  path,
  ...(personalPath ? { personalPath } : {}),
  ...(may ? { may } : {}),
  ...(edition ? { edition } : {}),
  ...(page ? { page } : {}),
});

/** One entry a line: a change shows as the lines it touches. */
export const settingsMapJson = (entries: SettingsMapEntry[]) =>
  `[\n${entries.map((e) => `  ${JSON.stringify(e)}`).join(",\n")}\n]\n`;

if (import.meta.main) {
  const { entries, unread } = settingsMap();
  if (unread.length) {
    console.error(
      `Settings rows whose title isn't t("…"): give each a key, or list it in DATA_ROWS.\n${unread.join("\n")}`,
    );
    process.exit(1);
  }
  writeFileSync(MAP_FILE, settingsMapJson(entries));
  console.log(`${relative(ROOT, MAP_FILE)}: ${entries.length} entries`);
}
