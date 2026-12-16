import { expect, test } from "bun:test";
import { previewLinks } from "../src/lib/preview-links";

test("classify before limiting and preserve ranges and Markdown destinations", () => {
  const base = "https://github.com/example/demo";
  const words = [
    "https://a.example.com",
    "https://b.example.com",
    "https://c.example.com",
    "https://d.example.com",
    `[a](${base}/issues/1)`,
    base + "/issues/1?utm_source=test",
    base + "/blob/main/a#L2",
    base + "/blob/main/a#L3",
    base + "/pull/2",
    "`" + base + "/issues/3`",
  ].join(" ");
  expect(previewLinks(words)).toHaveLength(6);
  expect(previewLinks(words, [], true).slice(3)).toEqual([
    base + "/issues/1",
    base + "/blob/main/a#L2",
    base + "/blob/main/a#L3",
    base + "/pull/2",
  ]);
  expect(
    previewLinks(Array.from({ length: 100 }, (_, i) => base + "/issues/" + (i + 1)).join(" "), [], true),
  ).toHaveLength(32);
});
