import { expect, test } from "bun:test";
import { addTags, matchingOptions } from "../src/features/chat/forum-options";

test("search covers 128 tags without losing selection or changing order", () => {
  const items = Array.from({ length: 128 }, (_, i) => ({ label: `Client request ${i}`, active: i === 127 }));
  expect(matchingOptions(items, "127 CLIENT")).toEqual([items[127]]);
  expect(matchingOptions(items, " ")).toEqual(items);
  expect(matchingOptions(items, "none")).toHaveLength(0);
});
test("tag editing preserves existing names and rejects invalid pastes", () => {
  expect(addTags(["old"], " new, old,valid,")).toEqual(["old", "new", "valid"]);
  expect(addTags(["old"], "old")).toBeNull();
  expect(addTags([], "x".repeat(49))).toBeNull();
  expect(
    addTags(
      Array.from({ length: 128 }, (_, i) => String(i)),
      "extra",
    ),
  ).toBeNull();
});
