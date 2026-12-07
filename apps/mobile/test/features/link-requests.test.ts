import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = (path: string) => readFileSync(join(import.meta.dir, "../../src/features/chat", path), "utf8");

// ADR 0278 §8: an agent may have written the address, and its host can carry what the agent read.
test("a link's pill and a table's link ask nothing of the site; a card is asked for by its message", () => {
  expect(source("LinkPillText.tsx")).not.toContain("uri: `https://");
  expect(source("MessageSpans.tsx")).toContain("<SiteIcon host={site.host} letterOnly />");
  expect(source("LinkPreviews.tsx")).toContain("useLinkPreview(orgId, href, messageId)");
  expect(source("MessageRow.tsx").match(/<LinkPreviews [^>]*messageId=\{m\.id\}/g)).toHaveLength(2);
});
