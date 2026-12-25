import { expect, test } from "bun:test";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { leaveMenu } from "../native";

// Before anything of the app loads: some of it asks once which phone it is on.
const { Platform } = await import("react-native");
Object.assign(Platform, { OS: "android" });
const { controls, on, press, show } = await import("../render");
const { pickOne } = await import("../../src/features/shared/PickerSheet");
const { Button } = await import("../../src/ui");

test("on Android too a few short choices open as the system's menu, over the app's root", async () => {
  const answers: (string | null)[] = [];
  const options = ["Low", "High"].map((label) => ({ key: label.toLowerCase(), label }));
  const ask = async () => void answers.push(await pickOne({ title: "Priority", value: "high", options }));
  await show(<Button variant="primary" label="Priority" onPress={ask} />);
  await press("Priority");
  expect(controls()).toEqual(["Low", "High"]);
  expect(on().getByRole("menuitemradio", { checked: true }).textContent).toBe("High");
  await press("Low");
  await press("Priority");
  await act(async () => leaveMenu());
  expect([answers, controls()]).toEqual([["low", null], ["Priority"]]);
});
