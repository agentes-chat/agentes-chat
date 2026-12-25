import { expect, test } from "bun:test";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { goesBack } from "../native";

// Before anything of the app loads: some of it asks once which phone it is on.
const { Platform } = await import("react-native");
Object.assign(Platform, { OS: "android" });
const { phone, show } = await import("../render");
const { ActivityScreen } = await import("../../src/features/activity/ActivityScreen");

test("Android's back gives the whole inbox back before it leaves the place", async () => {
  await show(<ActivityScreen />, { params: { filter: "mentions" } });
  await act(async () => goesBack());
  expect(phone.params).toEqual({ filter: "all" });
});
