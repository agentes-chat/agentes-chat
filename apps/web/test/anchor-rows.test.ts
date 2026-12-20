import { describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

describe("what the list may anchor on (layout.css)", () => {
  test("a conversation's own row (a call's recap) always holds the place; only a message not drawn yet gives it up", async () => {
    const css = await Bun.file(new URL("../src/layout.css", import.meta.url).pathname).text();
    const selector = css
      .match(/\n(:where\(\.channel__messages\[data-anchor-drawn\]\)[^{]+)\{\s*overflow-anchor: none;/)?.[1]
      ?.trim();
    expect(selector).toBeTruthy();
    const doc = document;
    doc.body.innerHTML =
      '<div class="channel__messages" data-anchor-drawn><div class="cn-system" data-message-id="recap"></div>' +
      '<div class="ac-msg" data-message-id="skipped"></div><div class="ac-msg" data-message-id="drawn" data-sized></div></div>';
    const gives = (id: string) => doc.querySelector(`[data-message-id="${id}"]`)?.matches(selector ?? "");
    expect(gives("recap")).toBe(false);
    expect(gives("skipped")).toBe(true);
    expect(gives("drawn")).toBe(false);
  });
});
