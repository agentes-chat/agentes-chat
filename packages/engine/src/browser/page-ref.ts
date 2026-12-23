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

/**
 * The pages a message is about (`meta.pages`, ADR 0335 §1), under it in the agent's context. Everything a page wrote
 * (its title, the selected words, the markup) is outside text. The person's request is the message alone.
 */
export function pagesLine(meta: Record<string, unknown> | null | undefined): string {
  const pages = cleanPages(meta?.pages);
  if (!pages.length) return "";
  const tabs = pages.flatMap((p) => (p.tab ? [p.tab] : []));
  const open = tabs.length
    ? `, shared with you as tab ${tabs.join(", ")}: read it with ${PERSONAL_BROWSER} before you answer about what is on it`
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
