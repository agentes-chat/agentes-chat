import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STRINGS, serverText } from "@agenteschat/i18n";
import { HELP, HELP_PAGES, type HelpBlock, type HelpDocument, type HelpSlug } from "@agenteschat/i18n/help";
import { type AppLocale, LOCALE_CODES } from "@agenteschat/i18n/locale";
import {
  inSettings,
  SETTINGS_MAP,
  SETTINGS_PAGES,
  type SettingsView,
  settingsPath,
} from "@agenteschat/i18n/settings-map";
import { leaves } from "@agenteschat/i18n/tree";
import { WORDS } from "../src/email/words";
import { localizePlaces, PLACE_IDS, place, setPlacesUrl } from "../src/places";
import { productHelp } from "../src/product-help";

/**
 * Every whole path of Settings that the help, the agents' standing instructions, the errors, the mails, the apps' own
 * lines, the self-hosting guide and the setup name, held to the lists the apps draw: for an owner, a member and a person
 * with a narrow role, in a team's workspace, a person's own and one they share, on agentes.chat Cloud and on a server of
 * one's own, on the web and the phone. A page that is renamed or moves fails here until every line that names it follows.
 */

const ROOT = join(import.meta.dir, "../../..");
/** The apps' own lists. By path: their sources are typed in their own packages. */
const load = async <T = Record<string, unknown>>(path: string) => (await import(join(ROOT, path))) as T;
interface Item {
  id: string;
  label: string;
}
type Org = Record<string, unknown>;
const web = await load<{
  settingsNavModel: (t: unknown, org: Org, server: unknown, others: number) => { main: Item[]; advanced: Item[] };
  settingsShort: (org: Org, server: unknown, others: number) => string[];
  SETTINGS_SECTIONS: { id: string; allowed: (org: Org, server: unknown) => boolean }[];
}>("apps/web/src/pages/settings-sections.ts");
const { settingsTabs } = await load<{
  settingsTabs: (entry: string, open: string[], short: string[]) => string[];
}>("packages/client/src/lib/settings-nav.ts");
const { settingsIndex } = await load<{
  settingsIndex: (reach: Org) => { id: string; scope: string; label: string; path: string[] }[];
}>("apps/mobile/src/features/settings/settings-search.ts");

const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), "utf8")) as Record<string, unknown>;
const keysOf = async (dir: string, code: AppLocale): Promise<Record<string, unknown>> =>
  code === "en" || code === "pt-BR"
    ? (Object.values(await load<Record<string, Record<string, unknown>>>(`${dir}/keys.${code}.ts`)).find(
        (v) => typeof v === "object",
      ) ?? {})
    : json(`${dir}/locales/${code}.json`);
const phoneWords = new Map<AppLocale, Map<string, unknown>>();
const desktopWords = new Map<AppLocale, Map<string, unknown>>();
for (const code of LOCALE_CODES) {
  phoneWords.set(
    code,
    new Map(leaves(await keysOf("apps/mobile/src/features/i18n", code)).map(([k, v]) => [`mobile.${k}`, v])),
  );
  desktopWords.set(code, new Map(leaves(await keysOf("apps/desktop/src/i18n", code))));
}
const say = (code: AppLocale, key: string) =>
  key.startsWith("mobile.") ? String(phoneWords.get(code)?.get(key)) : serverText(code, key);

const RIGHTS = [...new Set(["read", ...SETTINGS_MAP.flatMap((e) => e.may ?? [])])];
const PEOPLE = { owner: RIGHTS, member: ["read"], narrow: ["read", "manage_connectors"] } as const;

interface World extends SettingsView {
  name: string;
}
const WORLDS: World[] = [true, false].flatMap((cloud) =>
  (
    [
      ["a team's", false, false],
      ["a person's own", true, false],
      ["one a person shares", true, true],
    ] as const
  ).map(([whose, personal, others]) => ({
    name: `${whose} workspace ${cloud ? "on agentes.chat Cloud" : "on a server of one's own"}`,
    cloud,
    personal,
    others,
  })),
);

/** Each page `rights` opens in that workspace's list on the web, by its whole path as `code` reads it. */
function onWeb(world: World, code: AppLocale, rights: readonly string[] = RIGHTS): Map<string, string> {
  const org = { id: "o", mode: world.personal ? "personal" : "team", permissions: rights, agentMail: {} };
  const server = { cloud: world.cloud, ...(world.cloud ? { billingUrl: "https://billing.example.com" } : {}) };
  const others = world.others ? 1 : 0;
  const nav = web.settingsNavModel((key: string) => say(code, key), org, server, others);
  const open = web.SETTINGS_SECTIONS.filter((s) => s.allowed(org, server)).map((s) => s.id);
  const short = web.settingsShort(org, server, others);
  const out = new Map<string, string>();
  const add = (items: Item[], under: string[]) => {
    for (const { id, label } of items)
      for (const s of [id, ...settingsTabs(id, open, short)])
        out.set([...under, label, ...(s === id ? [] : [say(code, `settings.section.${s}`)])].join(" › "), s);
  };
  add(nav.main, []);
  add(nav.advanced, [say(code, "settings.advanced")]);
  return out;
}

/** The same on the phone, whose groups are headings on the same screen: only Advanced opens. A page under You has no path. */
function onPhone(world: World, code: AppLocale): Map<string, string> {
  const org = { id: "o", mode: world.personal ? "personal" : "team", permissions: RIGHTS, agentMail: {} };
  const list = settingsIndex({ org, others: world.others ? 1 : 0, billing: world.cloud, links: true, about: true });
  return new Map(
    list.map((e) => {
      const steps = [...e.path, e.label].filter((k) => !k.startsWith("mobile.settings.group."));
      const words = steps.slice(1).map((k) => say(code, k));
      return [
        e.scope === "me" ? `You: ${words.join(" › ")}` : words.join(" › "),
        e.id === "computers" ? "devices" : e.id,
      ];
    }),
  );
}

const plain = (text: string) => text.replace(/\u00a0/g, " ").replaceAll(" → ", " › ");
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Another product's settings, as its name comes before the word: the Mac's, a Claude organization's. */
const OTHER_SETTINGS = /(?:System|Organization|システム|시스템|系统|組織の?|조직|맞춤|组织) ?$/;
/** Every path from Settings in a text: what follows "Settings › ". An agent's page has a Settings of its own. */
function pathsIn(text: string, code: AppLocale): string[] {
  const words = plain(text);
  const settings = say(code, "settings.title");
  const advanced = say(code, "settings.advanced");
  const inside = advanced.endsWith(settings) ? advanced.slice(0, -settings.length) : null;
  return [...words.matchAll(new RegExp(`${escaped(settings)} › `, "g"))].flatMap((m) => {
    const before = words.slice(0, m.index);
    if (OTHER_SETTINGS.test(before) || before.endsWith(" › ") || (inside && before.endsWith(inside))) return [];
    return [words.slice(m.index + m[0].length).split(/\*\*|\n/)[0] as string];
  });
}
/** Whether `text` starts with `name`, whole. The languages written with no spaces have no end of a word to look for. */
const starts = (text: string, name: string) =>
  text.startsWith(name) &&
  (/[\p{sc=Han}\p{sc=Kana}\p{sc=Hira}\p{sc=Hang}]$/u.test(name) ||
    !/^[\p{sc=Latin}\p{sc=Cyrillic}\p{N}]/u.test(text.slice(name.length)));
/** The page a path names, the longest that is the start of it. */
const pageOf = (path: string, pages: ReadonlyMap<string, string>) =>
  [...pages.keys()].filter((p) => starts(path, p)).sort((a, b) => b.length - a.length)[0];

/** Every word of the apps in a language, for what a path names after its page. */
const said = (code: AppLocale) => leaves(STRINGS[code]).flatMap(([, v]) => (typeof v === "string" ? [plain(v)] : []));
const template = (text: string) =>
  new RegExp(`^${plain(text).split("{{device}}").map(escaped).join("(?:\\{\\{device\\}\\}|[^›]+?)")}`);
/** Whether a path is one of the desktop app's own: Settings › This computer › Overview. */
function onDesktop(path: string, code: AppLocale) {
  const word = (key: string) => String(desktopWords.get(code)?.get(`settings.nav.${key}`) ?? "");
  const [first = "", ...rest] = path.split(" › ");
  const second = rest.join(" › ");
  return (
    template(word("thisDevice")).test(first) &&
    ["overview", "folders", "server", "activity", "app"].some((k) => word(k) && template(word(k)).test(second))
  );
}

/** What is wrong with the paths `text` names, on `pages`. */
function wrongIn(text: string, code: AppLocale, pages: ReadonlyMap<string, string>, words = said(code)) {
  return pathsIn(text, code).filter((path) => {
    if (onDesktop(path, code)) return false;
    const page = pageOf(path, pages);
    const next = page === undefined ? "" : path.slice(page.length);
    return page === undefined || (next.startsWith(" › ") && !words.some((w) => w && starts(next.slice(3), w)));
  });
}

test("the check sees a path that isn't there, one that skips a step and one that goes on to nothing", () => {
  const pages = onWeb(WORLDS[0] as World, "en");
  const wrong = (text: string) => wrongIn(text, "en", pages);
  expect(wrong("In **Settings › General**.")).toEqual(["General"]);
  expect(wrong("In Settings › Invitations")).toEqual(["Invitations"]);
  expect(wrong("**Settings › Vault › Nowhere at all**")).toEqual(["Vault › Nowhere at all"]);
  expect(wrong("**Settings › People › Invitations**, **Settings › Vault**, System Settings › Energy")).toEqual([]);
  expect(wrong("**Settings › This computer › Overview**")).toEqual([]);
  expect(wrong("**Settings › This computer › Nowhere**")).toEqual(["This computer › Nowhere"]);
});

describe("the settings map", () => {
  for (const world of WORLDS)
    test(`names each page as the list has it, in ${world.name}`, () => {
      const pages = new Map([...onWeb(world, "en")].map(([path, id]) => [id, path]));
      const mine = SETTINGS_MAP.filter((e) => inSettings(e) && (!e.edition || (e.edition === "cloud") === world.cloud));
      const at = (e: (typeof mine)[number]) =>
        settingsPath(e, world)
          .map((k) => say("en", k))
          .join(" › ");
      expect(mine.filter((e) => pages.get(e.screen) !== at(e)).map((e) => `${e.screen}: ${at(e)}`)).toEqual([]);
      expect(new Set(mine.map((e) => e.screen))).toEqual(new Set(pages.keys()));
    });

  test("says what each page asks of a person, and where the phone keeps it", () => {
    const world = WORLDS[0] as World;
    for (const [who, rights] of Object.entries(PEOPLE)) {
      const open = new Set(onWeb(world, "en", rights).values());
      const has = (may: readonly string[] = []) => may.every((p) => (rights as readonly string[]).includes(p));
      const wrong = SETTINGS_PAGES.filter((e) => e.edition !== "selfhost" && has(e.may) !== open.has(e.screen));
      expect({ who, wrong: wrong.map((e) => e.screen) }).toEqual({ who, wrong: [] });
    }
    const phone = new Map([...onPhone(world, "en")].map(([path, id]) => [id, path]));
    const at = (e: (typeof SETTINGS_PAGES)[number]) =>
      settingsPath(e, world)
        .map((k) => say("en", k))
        .join(" › ");
    const kept = Object.fromEntries(
      SETTINGS_PAGES.map((e) => {
        const path = phone.get(e.screen);
        const own = path === say("en", e.path.at(-1) as string) || e.screen === "access";
        return [
          e.screen,
          !path ? "none" : path.startsWith("You: ") ? "you" : path === at(e) ? "same" : own ? "line" : path,
        ];
      }),
    );
    expect(kept).toEqual(
      Object.fromEntries(
        SETTINGS_PAGES.map((e) => [
          e.screen,
          e.webOnly
            ? "none"
            : e.screen === "general"
              ? say("en", "settings.section.general")
              : e.screen === "media"
                ? `${say("en", "settings.advanced")} › ${say("en", "settings.section.media")}`
                : (e.phone ?? "same"),
        ]),
      ),
    );
  });
});

const linesOf = (doc: HelpDocument) => {
  const lines = (b: HelpBlock) => (typeof b === "string" ? [b] : "list" in b ? b.list : []);
  return [doc.summary, ...doc.sections.flatMap((s) => [s.heading, ...s.blocks.flatMap(lines)])];
};

describe("the help pages", () => {
  test("name each place as a team's list has it on the edition the page is for, in every language", () => {
    const wrong: string[] = [];
    let named = 0;
    for (const code of LOCALE_CODES) {
      const team = (cloud: boolean) => onWeb({ name: "", cloud, personal: false, others: false }, code);
      const pages = { cloud: team(true), selfhost: team(false), both: new Map([...team(true), ...team(false)]) };
      const words = said(code);
      for (const [slug, doc] of Object.entries(HELP[code]) as [HelpSlug, HelpDocument][])
        for (const line of linesOf(doc)) {
          named += pathsIn(line, code).length;
          wrong.push(...wrongIn(line, code, pages[HELP_PAGES[slug]], words).map((p) => `${code} ${slug}: ${p}`));
        }
    }
    expect(wrong).toEqual([]);
    expect(named).toBeGreaterThan(60 * LOCALE_CODES.length);
  });
});

describe("product_help", () => {
  /** Every question that names a page, and every section of every help page. */
  const questions = (world: World): [string, string][] => [
    ...SETTINGS_PAGES.map((e): [string, string] => [say("en", e.path.at(-1) as string), "settings"]),
    ...(Object.keys(HELP_PAGES) as HelpSlug[])
      .filter((s) => HELP_PAGES[s] === "both" || HELP_PAGES[s] === (world.cloud ? "cloud" : "selfhost"))
      .flatMap((slug) => (HELP.en[slug]?.sections ?? []).map((s): [string, string] => [s.heading, slug])),
  ];

  for (const world of WORLDS)
    for (const [who, rights] of Object.entries(PEOPLE))
      test(`gives ${who === "owner" ? "an owner" : who === "member" ? "a member" : "a person with a narrow role"} the paths of ${world.name}, and says which they can't open and where the phone has them`, () => {
        const all = onWeb(world, "en");
        const theirs = onWeb(world, "en", rights);
        const phone = new Map([...onPhone(world, "en")].map(([path, id]) => [id, path]));
        const words = said("en");
        const can = (p: string) => (rights as readonly string[]).includes(p);
        const wrong: string[] = [];
        for (const [question, page] of questions(world)) {
          const edition = world.cloud ? "cloud" : "selfhost";
          const answer = plain(productHelp(question, "en", edition, page, null, { ...world, mail: true, can }));
          const bad = (what: string) => wrong.push(`${page} "${question}": ${what}`);
          const note = answer.split("\n").filter((l) => /^The person who asked can't open|^On the phone app/.test(l));
          for (const block of answer.split("\n\n## "))
            for (const path of pathsIn(block, "en")) {
              const name = pageOf(path, all);
              const id = name === undefined ? undefined : (all.get(name) as string);
              // A path goes on through one item's own page, "(that computer)", to what is on it.
              const [, rest] = path.split(/ › \(that [\w ]+\) › /);
              if (rest === undefined) wrongIn(`Settings › ${path}`, "en", all, words).map((p) => bad(p));
              if (!name || !id) {
                if (!onDesktop(path, "en")) bad(path);
                continue;
              }
              const leaf = name.split(" › ").at(-1) as string;
              if (!theirs.has(name) && !block.includes("doesn't have it.") && !note[0]?.includes(`${leaf} (needs`))
                bad(`${path}, which they can't open`);
              const there = phone.get(id);
              if (there === name || block.includes("Not on the phone app")) continue;
              const advanced = there?.startsWith(`${say("en", "settings.advanced")} › `);
              const says = !there
                ? "there"
                : there.startsWith("You: ")
                  ? "under You"
                  : advanced && world.personal
                    ? "under Advanced in Settings"
                    : there.endsWith(leaf) || id === "access"
                      ? "own in Settings"
                      : `is ${there}`;
              const clause = note
                .find((l) => l.startsWith("On the phone"))
                ?.split(/[:;] /)
                .find((c) => c.includes(leaf));
              if (!clause?.includes(says)) bad(`${path}, which the phone has as ${there}`);
            }
        }
        expect(wrong).toEqual([]);
      });

  test("a list of Settings has only the pages that person's has", () => {
    for (const world of WORLDS)
      for (const rights of Object.values(PEOPLE)) {
        const can = (p: string) => (rights as readonly string[]).includes(p);
        const reader = { ...world, mail: true, can };
        const answer = productHelp("Settings", "en", world.cloud ? "cloud" : "selfhost", "overview", null, reader);
        const list = answer.split("overview#settings")[1]?.split("\n\n")[1] ?? "";
        // What a page waits for is said after its path.
        const pages = pathsIn(list, "en").map((path) => path.split(". ")[0] as string);
        expect(new Set(pages)).toEqual(new Set(onWeb(world, "en", rights).keys()));
      }
  });
});

describe("the places the agents' instructions, tools and errors name", () => {
  for (const world of WORLDS)
    test(`are each on the list of ${world.name}`, () => {
      setPlacesUrl("", world.cloud);
      try {
        const wrong: string[] = [];
        for (const code of LOCALE_CODES) {
          const pages = onWeb(world, code);
          const words = said(code);
          for (const id of PLACE_IDS) {
            // On no Cloud list, and no text says it there.
            if (id === "voice" && world.cloud) continue;
            if (id === "billing" && !world.cloud) continue;
            const text = localizePlaces(place(id), code, { orgId: "o", agentId: "a", ...world });
            const section = /\/settings\/(\w+)\)$/.exec(text)?.[1];
            const name = text.slice(1, text.indexOf("]("));
            if (!section) continue;
            const path = pathsIn(name, code)[0] ?? "";
            if (wrongIn(name, code, pages, words).length || pages.get(pageOf(path, pages) ?? "") !== section)
              wrong.push(`${code} ${id}: ${name}`);
          }
        }
        expect(wrong).toEqual([]);
      } finally {
        setPlacesUrl("");
      }
    });
});

describe("the apps' own lines, the errors and the mails", () => {
  /** Lines about another product's settings: the phone's or the Mac's, a coding app, a provider's site. */
  const OTHERS =
    /^(?:mobile\.)?(?:install|coding|database|connectFlow|devices\.(?:android|iphone|wifiPair|power))\.|^(?:brain\.(?:modelRegion|modelHow)|noAi\.rightHand\.model_region|connectAi\.chatgptCode|voice\.(?:blockedMac|openMacSettings)|(?:callMeeting|mobile\.phoneCall\.meeting)\.admit|apps\.(?:dialog|consent)|plugins\.\w+Flow|taskManager\.wait\.modelRegionNext|chat\.body\.\w*model_region)/;
  /** Said to somebody else than the only person there, or of the web's page alone. */
  const NOT_ALONE = new Set(["auth.forgotHere.lead"]);
  const WEB_ONLY = new Set(["voice.setup.ownerPhone"]);

  test("name each place as the list of whoever reads them has it, in every language", () => {
    const wrong: string[] = [];
    let named = 0;
    for (const code of LOCALE_CODES) {
      const words = [...said(code), ...[...(phoneWords.get(code)?.values() ?? [])].map(String)];
      const lines = [...leaves(STRINGS[code]), ...(phoneWords.get(code) ?? [])].filter(
        (l): l is [string, string] => typeof l[1] === "string" && !OTHERS.test(l[0]) && pathsIn(l[1], code).length > 0,
      );
      named += lines.length;
      for (const world of WORLDS) {
        const lists = { web: onWeb(world, code), phone: onPhone(world, code) };
        for (const [key, text] of lines) {
          if (world.personal && !world.others && NOT_ALONE.has(key)) continue;
          for (const [app, pages] of Object.entries(lists)) {
            if ((app === "phone" && WEB_ONLY.has(key)) || (app === "web" && key.startsWith("mobile."))) continue;
            // Voice is a page of a server of one's own.
            if (WEB_ONLY.has(key) && world.cloud) continue;
            const general = world.personal ? "generalPersonal" : app === "phone" ? "general" : null;
            const page = say(code, general ? `settings.section.${general}` : "settings.group.org");
            const found = wrongIn(text.replaceAll("{{general}}", page), code, pages, words);
            wrong.push(...found.map((p) => `${code} ${key} on the ${app}, ${world.name}: ${p}`));
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(named).toBeGreaterThan(10 * LOCALE_CODES.length);
  });

  /** A mail's words, those a function writes included: its source has the letters outside ASCII escaped. */
  const mails = (code: AppLocale): [string, string][] =>
    leaves(WORDS[code]).map(([k, v]) => [
      `mail.${k}`,
      String(v).replace(/\\(?:u([\da-f]{4})|x([\da-f]{2}))/gi, (_, u, x) =>
        String.fromCharCode(Number.parseInt(u ?? x, 16)),
      ),
    ]);
  const everyLine = (code: AppLocale): [string, string][] =>
    [...leaves(STRINGS[code]), ...(phoneWords.get(code) ?? []), ...mails(code)].flatMap(([k, v]) =>
      typeof v === "string" && !OTHERS.test(k) ? [[k, plain(v)]] : [],
    );
  /** The words that send somebody to a page by its name alone: "in Devices", "Open People". */
  const sendsTo = (name: string) => new RegExp(`\\b(?:in|under|[Oo]pen) (?:${name})(?!\\p{L})`, "u");

  test("no mail names a place by hand", () => {
    for (const code of LOCALE_CODES)
      expect({ code, paths: mails(code).flatMap(([, v]) => pathsIn(v, code)) }).toEqual({ code, paths: [] });
  });

  test("none sends anybody to a page by a name it had before", () => {
    const old = sendsTo("Connectors|Members|Computers|AI accounts|AI keys|General|Sectors|Agents and access");
    expect(everyLine("en").filter(([, v]) => old.test(v))).toEqual([]);
  });

  test("each says, in every language, the page's name there that the English line says", () => {
    const names = [...new Set(SETTINGS_PAGES.map((e) => e.path.at(-1) as string))];
    const sent = everyLine("en").flatMap(([k, v]) =>
      names.filter((name) => sendsTo(escaped(say("en", name))).test(v)).map((name): [string, string] => [k, name]),
    );
    expect(sent.length).toBeGreaterThan(20);
    const wrong = LOCALE_CODES.flatMap((code) => {
      const lines = new Map(everyLine(code));
      return sent.flatMap(([key, name]) => {
        const page = say(code, name);
        // Polish and Russian change a name's ending in a sentence.
        const stem = code === "pl" || code === "ru" ? page.slice(0, -1) : page;
        const text = lines.get(key);
        return text === undefined || text.includes(stem) ? [] : [`${code} ${key}: "${text}" for ${page}`];
      });
    });
    expect(wrong).toEqual([]);
  });
});

describe("the guides and what is read before there is a workspace", () => {
  /** Settings of an app that is not ours, or of an agent's page. */
  const ELSEWHERE = /^(?:Privacy & Security|Apple Accounts|CORS policy|\(its name\))/;
  const paths = (file: string) => {
    const text = readFileSync(join(ROOT, file), "utf8").replace(/\s*\n(?:#\s*|\s+)?(?=\S)/g, " ");
    return pathsIn(text, "en").filter((p) => !ELSEWHERE.test(p));
  };
  const own = WORLDS.filter((w) => !w.cloud);

  for (const file of ["SELF_HOSTING.md", "CONTRIBUTING.md", ".env.example", "deploy/coolify/README.md"])
    test(`${file} names each place as a team's list on its own server has it`, () => {
      const pages = onWeb(own[0] as World, "en");
      const found = paths(file);
      expect(found.length).toBeGreaterThan(0);
      expect(found.flatMap((p) => wrongIn(`Settings › ${p}`, "en", pages))).toEqual([]);
    });

  for (const file of ["install.sh", "packages/setup/src/lib.ts", "packages/setup/src/cli.ts"])
    test(`${file} names each place for a team and for a person alone`, () => {
      const advanced = say("en", "settings.advanced");
      for (const path of paths(file))
        for (const world of own) {
          const team = !world.personal && path.includes(`, under ${advanced} in a team's workspace`);
          const said = `Settings › ${team ? `${advanced} › ` : ""}${path}`;
          expect({ world: world.name, wrong: wrongIn(said, "en", onWeb(world, "en")) }).toEqual({
            world: world.name,
            wrong: [],
          });
        }
    });

  test("the browser extension says the page people choose its agents on by its name", () => {
    const source = readFileSync(join(ROOT, "apps/browser-extension/src/words.ts"), "utf8");
    expect(source).toContain(`under ${say("en", "settings.section.devices")}.`);
    expect(source).toContain(`em ${say("pt-BR", "settings.section.devices")},`);
  });
});
