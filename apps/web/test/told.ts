import { SECRET } from "../../browser-extension/src/dom";

/**
 * All an agent may be told of a page of ours, when a person asks about it from the browser extension's panel: its words
 * and what its fields hold, but for what the page marks as private (ADR 0341 §5).
 */
export function told(page: Element = document.body): string {
  const words: string[] = [];
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode())
    if (!text.parentElement?.closest(SECRET)) words.push(text.textContent ?? "");
  for (const field of page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea"))
    if (!field.closest(SECRET)) words.push(field.value);
  return words.join("\n");
}
