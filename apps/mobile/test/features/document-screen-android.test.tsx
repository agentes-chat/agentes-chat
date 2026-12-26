import { expect, test } from "bun:test";
import { now, tell } from "../native";

// Before anything of the app loads: some of it asks once which phone it is on.
const { Platform } = await import("react-native");
Object.assign(Platform, { OS: "android" });
const { caretsStay, open, p } = await import("../document");
const { press } = await import("../render");

/** Writing in a document where the system moves the caret by itself its own way (`document.tsx`). */
caretsStay();

test("a field opened from a menu has the keyboard up once the menu's own window is gone", async () => {
  await open([p("a", "Buy flour")]);
  await press("Buy flour", { hold: 500 });
  await press("Edit the text");
  expect([document.activeElement?.tagName, now.keyboard]).toEqual(["TEXTAREA", false]);
  tell("app focus");
  expect(now.keyboard).toBe(true);
});
