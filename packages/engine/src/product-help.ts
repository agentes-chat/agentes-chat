import { serverText } from "@agenteschat/i18n";
import { DOCS_SITE, docsUrl } from "@agenteschat/i18n/docs";
import { HELP, HELP_PAGES, type HelpBlock, type HelpDocument, type HelpSlug } from "@agenteschat/i18n/help";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { SETTINGS_MAP, type SettingsMapEntry } from "@agenteschat/i18n/settings-map";
import { placeName } from "./places";
import { lineLocale } from "./requester";
import type { ToolDefinition, ToolSource } from "./tools/types";

type Edition = Exclude<(typeof HELP_PAGES)[HelpSlug], "both">;

/** At most this many help sections, and as many settings, per answer: enough to answer, little enough to stay cheap. */
const MAX_SECTIONS = 3;
/** The `page` that searches the settings map alone. */
const SETTINGS_PAGE = "settings";

// Keep the extension distinct from the very common Portuguese noun "agentes".
const wordsOf = (text: string) => text.toLowerCase().match(/\.agentes(?![\p{L}\p{N}.])|[\p{L}\p{N}]{2,}/gu) ?? [];

function blockText(b: HelpBlock) {
  if (typeof b === "string") return b;
  if ("list" in b) return b.list.map((l) => `- ${l}`).join("\n");
  // A copyable SKILL.md can have its own fenced examples inside the guide's code block.
  const fence = b.code.includes("```") ? "````" : "```";
  return `${fence}\n${b.code}\n${fence}`;
}

/** The pages' links between themselves, made public addresses an agent can hand a person. */
const publicLinks = (text: string, locale: AppLocale) =>
  text
    .replace(
      /\]\(\/help\/([a-z-]+)(?:#([\w-]+))?\)/g,
      (_, slug: string, id?: string) => `](${docsUrl(locale, slug, id)})`,
    )
    .replace(/\]\((\/[^)\s]*)\)/g, (_, path: string) => `](${DOCS_SITE}${path})`);

/** A setting's words in `at`, a name's `{{name}}` as "…". */
const words = (at: AppLocale, key: string) => serverText(at, key).replace(/\{\{\s*\w+\s*\}\}/g, "…");

/** Where a setting is, as a person clicks to it: Settings › Appearance › Sidebar › Agents in the list. */
function settingPath(at: AppLocale, e: SettingsMapEntry, path = e.path) {
  const start = e.screen.startsWith("agent:") ? "An agent's page" : words(at, "shell.settings");
  return [start, ...path, ...(e.card ? [e.card] : []), ...(e.title ? [e.title] : [])]
    .map((k, i) => (i === 0 ? k : words(at, k)))
    .join(" › ");
}

/** A settings map entry as product_help answers it: its path, choices, help line, who may and how to open it. */
function settingText(at: AppLocale, e: SettingsMapEntry) {
  return [
    `## ${settingPath(at, e)}`,
    ...(e.personalPath ? [`In a personal workspace: ${settingPath(at, e, e.personalPath)}`] : []),
    ...(e.choices ? [`Choices: ${e.choices.map((k) => words(at, k)).join(" · ")}`] : []),
    ...(e.hint ? [words(at, e.hint)] : []),
    ...(e.may
      ? [`Needs the permission: ${e.may.join(", ")}.`]
      : e.screen.startsWith("agent:")
        ? ["Needs: the agent's owner, one of its editors, or the permission manage_agents."]
        : []),
    ...(e.page
      ? [`Opens with \`offer_open_page\` page "${e.page}"${e.page === "agent" ? " (with the agent)" : ""}.`]
      : []),
  ].join("\n");
}

interface Candidate {
  key: string;
  kind: "help" | "setting";
  heading: string[];
  body: string[];
  render: () => string;
}

/**
 * The help pages' best sections for `query`, and the settings map's best places (scripts/settings-map.ts: every
 * settings screen, card and control, made from the web app's source), in `locale` with English beside it (an agent may
 * ask in either), each help section with its public link. `page` keeps the search to one page (`settings`: the map).
 * Only what `edition` has: a Cloud agent never answers from the self-host install, nor a self-hosted one from the
 * Cloud's managed computer.
 * ponytail: a naive word match (prefix, rarer words weigh more, a heading's twice); the hybrid search in
 * `search.ts` over the pages if agents miss sections that are there.
 */
export function productHelp(query: string, locale: AppLocale, edition: Edition, page?: string): string {
  const wanted = [...new Set(wordsOf(query))];
  const all = (Object.keys(HELP_PAGES) as HelpSlug[]).filter(
    (s) => HELP_PAGES[s] === "both" || HELP_PAGES[s] === edition,
  );
  const slugs = page === SETTINGS_PAGE ? [] : all.includes(page as HelpSlug) ? [page as HelpSlug] : all;
  const settings = !page || page === SETTINGS_PAGE || !all.includes(page as HelpSlug);
  const locales = locale === "en" ? ["en" as const] : [locale, "en" as const];
  const candidates: Candidate[] = locales.flatMap((at) => [
    ...slugs.flatMap((slug) => {
      const doc = HELP[at][slug] as HelpDocument | undefined;
      return (doc?.sections ?? []).map((section) => ({
        key: `${slug}#${section.id}`,
        kind: "help" as const,
        heading: wordsOf(`${doc?.title} ${section.heading}`),
        body: wordsOf(section.blocks.map(blockText).join(" ")),
        render: () =>
          [
            `## ${doc?.title} › ${section.heading}`,
            `Link: ${docsUrl(at, slug, section.id)}`,
            publicLinks(section.blocks.map(blockText).join("\n\n"), at),
          ].join("\n"),
      }));
    }),
    ...(settings ? SETTINGS_MAP : [])
      .filter((e) => !e.edition || e.edition === edition)
      .map((e, i) => ({
        key: `setting#${i}`,
        kind: "setting" as const,
        heading: wordsOf([e.card, e.title].flatMap((k) => (k ? [words(at, k)] : [])).join(" ")),
        body: wordsOf(
          [...e.path, ...(e.hint ? [e.hint] : []), ...(e.choices ?? [])].map((k) => words(at, k)).join(" "),
        ),
        render: () => settingText(at, e),
      })),
  ]);
  const has = (words: string[], w: string) => words.some((x) => x.startsWith(w));
  // A word few candidates hold says more about which one is meant ("VPS" more than "agent").
  const weight = new Map(
    wanted.map((w) => {
      const holding = candidates.filter((s) => has(s.heading, w) || has(s.body, w)).length;
      return [w, 1 + Math.log((candidates.length + 1) / (holding + 1))];
    }),
  );
  const best = new Map<string, Candidate & { score: number }>();
  for (const c of candidates) {
    const score = wanted.reduce(
      (sum, w) => sum + (weight.get(w) ?? 0) * (has(c.heading, w) ? 2 : has(c.body, w) ? 1 : 0),
      0,
    );
    // The person's language comes first, so it wins a tie with English.
    if (score > 0 && score > (best.get(c.key)?.score ?? 0)) best.set(c.key, { ...c, score });
  }
  const ranked = [...best.values()].sort((a, b) => b.score - a.score);
  const hits = (["help", "setting"] as const)
    .flatMap((kind) => ranked.filter((h) => h.kind === kind).slice(0, MAX_SECTIONS))
    .sort((a, b) => b.score - a.score);
  if (!hits.length) {
    const pages = all.map((slug) => `${slug} (${HELP.en[slug]?.title})`);
    return `Nothing in the help pages or the settings matches that. Try other words, or one page with \`page\`: ${pages.join(", ")}, ${SETTINGS_PAGE} (every settings screen and control). If it isn't there, say you're not sure rather than guess.`;
  }
  return hits.map((h) => h.render()).join("\n\n");
}

const EDITION_WORDS = {
  both: "agentes.chat Cloud and self-hosted servers",
  cloud: "agentes.chat Cloud only",
  selfhost: "self-hosted servers only",
} as const;

/** Every English help page whole, as Markdown with public links, each with the edition it speaks to. */
export const helpPagesMarkdown = () =>
  (Object.keys(HELP_PAGES) as HelpSlug[])
    .map((slug) => {
      const doc = HELP.en[slug] as HelpDocument;
      return [
        `## ${doc.title}`,
        `For: ${EDITION_WORDS[HELP_PAGES[slug]]}. Link: ${docsUrl("en", slug)}`,
        doc.summary,
        ...doc.sections.map((s) => `### ${s.heading}\n\n${publicLinks(s.blocks.map(blockText).join("\n\n"), "en")}`),
      ].join("\n\n");
    })
    .join("\n\n");

/**
 * The line "What you can do" gives every agent with `product_help`, the right hand included. The help pages are where
 * product facts live: a prompt points at them instead of copying them.
 */
export const productHelpGuidance = (openPage: boolean) =>
  `- Asked about agentes.chat itself (where a setting is, what a feature does, whether something is possible): answer from \`product_help\` (it knows every settings screen and control, with its exact path) and link its page${openPage ? ", or open the screen with `offer_open_page`" : ""}. Never write a path, a menu or a link that \`product_help\`, a tool's answer${openPage ? " or `offer_open_page`" : ""} didn't give you: if nothing matches, say you're not sure rather than guess. A computer, a server or a VPS is connected under ${placeName("devices")}.`;

/**
 * `product_help`: how agentes.chat itself works, from the help pages the server ships with. No scope, like the web
 * tools: the pages are public, and every agent, on every brain, should answer questions about the app it works in.
 */
export function createProductHelpToolSource(edition: Edition): ToolSource {
  const tools: ToolDefinition[] = [
    {
      name: "product_help",
      description:
        "Look up how agentes.chat itself works in its help pages and its map of every settings screen and control: where a setting is (its exact path), what a feature does, whether something is possible. Returns the best few help sections with their public links and settings with their paths. Query with the words a person would use, in their language or in English.",
      scope: "",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 2, maxLength: 300 },
          page: {
            type: "string",
            description: `One page's slug, to search only it; "${SETTINGS_PAGE}" for the settings alone.`,
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        const locale = await lineLocale(ctx.db, ctx.orgId, null, ctx.runId);
        return {
          content: productHelp(
            String(input.query ?? ""),
            locale,
            edition,
            typeof input.page === "string" ? input.page : undefined,
          ),
        };
      },
    },
  ];
  return { name: "product-help", tools: async () => tools };
}
