import { expect, test } from "bun:test";
import { checkMobileParity } from "./mobile-parity.mjs";

test("web-only changes and desktop-first exceptions require a concrete reason", () => {
  for (const body of [
    "Mobile: Adaptive",
    "Mobile: Core\nPhone: TBD",
    "Mobile: Core\n<!-- Phone: deleted -->",
    "Mobile: Core / Adaptive / Desktop-first",
    "Mobile: Adaptive\nMobile: Core",
  ])
    expect(checkMobileParity(body, false)).toBeTruthy();
  expect(checkMobileParity("Mobile: Desktop-first", true)).toBeTruthy();
  expect(
    checkMobileParity("Mobile: Desktop-first\nPhone: Monitor presentation requires a large display.", false),
  ).toBeNull();
  expect(checkMobileParity("Mobile: Adaptive", true)).toBeNull();
  expect(checkMobileParity("Mobile: Core", true)).toBeNull();
});
