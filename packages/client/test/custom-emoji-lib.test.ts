import { expect, test } from "bun:test";
import { ApiError } from "../src/api/http";
import { customEmojiErrorCode, customEmojiErrorText, importItemText } from "../src/lib/custom-emoji";

const t = ((key: string) => key) as unknown as Parameters<typeof customEmojiErrorText>[0];

test("a refusal about the workspace's emoji gets its own words; any other the usual ones", () => {
  expect(customEmojiErrorCode("custom_emoji.name_taken")).toBe("name_taken");
  expect(customEmojiErrorCode("reaction.unknown_emoji")).toBe("unknown_emoji");
  expect(customEmojiErrorCode("custom_emoji.something_new")).toBeNull();
  expect(customEmojiErrorCode(undefined)).toBeNull();
  expect(customEmojiErrorText(t, new ApiError(409, "custom_emoji.name_taken", "taken"))).toBe(
    "customEmoji.errors.name_taken",
  );
});

test("each file of an import says what became of it", () => {
  expect(importItemText(t, { file: "a.png", name: "a", status: "created" })).toBe("customEmoji.status.created");
  expect(importItemText(t, { file: "b.png", name: "b", status: "skipped", code: "custom_emoji.name_taken" })).toBe(
    "customEmoji.errors.name_taken",
  );
  // A reason these words don't know yet: the bare status.
  expect(importItemText(t, { file: "c.png", name: "c", status: "error", code: "custom_emoji.later" })).toBe(
    "customEmoji.status.error",
  );
});
