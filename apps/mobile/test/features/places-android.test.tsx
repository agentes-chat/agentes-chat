import { expect, test } from "bun:test";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { goesBack } from "../native";

// Before anything of the app loads: some of it asks once which phone it is on.
const { Platform } = await import("react-native");
Object.assign(Platform, { OS: "android" });
const { controls, on, phone, press, show } = await import("../render");
const { ActivityScreen } = await import("../../src/features/activity/ActivityScreen");
const { AgentsScreen } = await import("../../src/features/agents/AgentsScreen");

/** The word over the list that is on. */
const chosen = () => on().getByRole("tab", { selected: true }).textContent;

test("Android's back gives the whole inbox back before it leaves the place", async () => {
  await show(<ActivityScreen />, { params: { filter: "mentions" } });
  await act(async () => goesBack());
  expect(phone.params).toEqual({ filter: "all" });
});

test("in Agentes it first ends the choice of several, then gives the whole team back", async () => {
  await show(<AgentsScreen />);
  await press("Free");
  await press("Show agents");
  await press("Select");
  expect(controls()).toContain("Cancel");
  await act(async () => goesBack());
  expect([controls().includes("Cancel"), chosen()]).toEqual([false, "Free"]);
  await act(async () => goesBack());
  expect(chosen()).toBe("All");
});
