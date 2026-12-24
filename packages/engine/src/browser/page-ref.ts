import { browserSite, PAGE_LIMITS, type PageRef } from "@agenteschat/adapters/browser-device";
import { untrustedBlock } from "../untrusted";
import { PERSONAL_BROWSER } from "./types";

const plain = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
/** Keeps line breaks: a selected paragraph or an element's markup reads as it was. */
const block = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function pageRef(raw: unknown): PageRef | null {
  if (!raw || typeof raw !== "object") return null;
  const { url, title, tab, selection, element } = raw as Record<string, unknown>;
  const site = typeof url === "string" ? browserSite(url) : null;
  if (!site) return null;
  const words = block(selection, PAGE_LIMITS.selection);
  const mark = element && typeof element === "object" ? (element as Record<string, unknown>) : null;
  const html = block(mark?.html, PAGE_LIMITS.html);
  return {
    url: site.href,
    title: plain(title, PAGE_LIMITS.title) || site.host,
    ...(typeof tab === "string" && /^[a-z0-9-]{1,64}$/i.test(tab) ? { tab } : {}),
    ...(words ? { selection: words } : {}),
    ...(html ? { element: { label: plain(mark?.label, PAGE_LIMITS.title), html } } : {}),
  };
}

/** The pages a person sent with a message from the panel, read as input: at most `PAGE_LIMITS.pages`, bad ones out. */
export const cleanPages = (raw: unknown): PageRef[] =>
  Array.isArray(raw)
    ? raw
        .slice(0, PAGE_LIMITS.pages)
        .map(pageRef)
        .filter((p) => p !== null)
    : [];

/** Sent from beside a page the agent may work in: a tab shared with it, and not only words asked for (`draftLine`). */
export const sentBesidePage = (meta: Record<string, unknown> | null | undefined): boolean =>
  meta?.draft !== true && cleanPages(meta?.pages).some((p) => p.tab);

function teamNames(meta: Record<string, unknown> | null | undefined): string {
  if (!Array.isArray(meta?.team)) return "";
  return (meta.team as { name?: unknown; role?: unknown }[])
    .map(({ name, role }) => {
      const does = plain(role, 120);
      return `${plain(name, 80)}${does ? ` (${does})` : ""}`;
    })
    .join(", ");
}

/**
 * The same request as the check of a turn's end reads it: without the others in it, an agent that did its own part
 * reads as one that stopped midway, and is sent back for what a colleague is doing.
 */
export function ownPartOf(request: string, meta: Record<string, unknown> | null | undefined): string {
  const names = teamNames(meta);
  return names
    ? `${request.slice(0, 1500)}\n(sent at the same time to this agent and to ${names}. Each does only its own part: this agent is done once its own part is, and the rest is the others'.)`
    : request;
}

/**
 * One request the person sent to several agents at once from the panel (`meta.team`, ADR 0335 §7), each in their own
 * conversation: without this line all of them would do all of it.
 */
export function teamLine(meta: Record<string, unknown> | null | undefined): string {
  const names = teamNames(meta);
  if (!names) return "";
  return `\n(the person sent this same request, at the same time, to you and to ${names}, each in their own conversation. You all start now, and nobody divides the work for you: the finished result needs several pieces, from its beginning to its end. Take one piece, the one that fits what you do, that you can do without waiting for a colleague's, and leave the others theirs: never two joined together. Your first call is # and that piece, then the lines that do all of it, from opening its place to its last detail, and wait team as its last line. The browser tells you at once if a colleague has that piece, and what each of them is on. When something of yours matters to a colleague's, tell them with say, by name and in a few words. That wait ends once everybody's piece is in, and shows you the whole: make yours fit it, in one more call. When the whole still lacks a piece nobody has, take that one too, as a new part: with no place of its own on the page, it goes where the page has room for it. Exporting, publishing or sending is the person's, unless they asked for it. Go for the finished result a professional would hand over, and use only facts the person or the page gives: no made-up address, price, date or name. Answer for your part alone, in one line of at most 20 words that says the result: they read all of you side by side, and the page itself shows the details. Leave out what the others did, how you did it and what you didn't try.)`;
}

/** Asked for with Answer beside words they selected (`meta.draft`): the panel puts the block in the field in front. */
export const draftLine = (meta: Record<string, unknown> | null | undefined): string =>
  meta?.draft === true
    ? "\n(they are writing in a field of that page, and their browser puts your words there for them to check and send. Give the text they would send, ready to go and in the language of the page, alone in one ```text block. Before it, at most one short line for them. Don't fill the field or send anything yourself.)"
    : "";

/**
 * The pages a message is about (`meta.pages`, ADR 0335 §1), under it in the agent's context. Everything a page wrote
 * (its title, the selected words, the markup) is outside text. The person's request is the message alone.
 */
export function pagesLine(meta: Record<string, unknown> | null | undefined): string {
  const pages = cleanPages(meta?.pages);
  if (!pages.length) return "";
  const tabs = pages.flatMap((p) => (p.tab ? [p.tab] : []));
  const open = tabs.length
    ? `, shared with you as tab ${tabs.join(", ")}. They have it in front and mean it even when they don't say so: read it with ${PERSONAL_BROWSER} first, unless this turn already gives you the page, and what can be done there do there, in that tab, not in words. They watch it happen: start with the call itself, and write nothing before it. Answer in words alone when words are what they want`
    : "";
  const said = pages.map((p) =>
    [
      `address: ${p.url}`,
      `title: ${p.title}`,
      p.selection && `the words selected there:\n${p.selection}`,
      p.element && `the element they pointed at (${p.element.label}):\n${p.element.html}`,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const what = pages.length === 1 ? "the page" : `the ${pages.length} pages`;
  return `\n(sent from beside ${what} open in their browser${open})\n${untrustedBlock("the person's open page", said.join("\n\n"), PAGE_LIMITS.context)}`;
}
