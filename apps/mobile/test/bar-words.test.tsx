import { expect, test } from "bun:test";
import { act } from "../../../packages/ui/node_modules/@testing-library/react";
import { on, press, show } from "./render";

const { useHeaderActionOptions } = await import("../src/ui/headerActions");
const { Stack } = await import("expo-router");

/** A form's bar: "Create" stays off until there is something to create. */
function Form({ ready, onCreate }: { ready: boolean; onCreate: () => void }) {
  const options = useHeaderActionOptions({
    right: [{ icon: "check", sf: "checkmark", label: "Create", text: true, disabled: !ready, onPress: onCreate }],
  });
  return <Stack.Screen options={options} />;
}

test("a word of the bar that can't be pressed yet does nothing, though the system isn't told", async () => {
  let created = 0;
  const create = () => {
    created += 1;
  };
  await show(<Form ready={false} onCreate={create} />);
  const word = on().getByRole("button", { name: "Create" });
  expect(word.getAttribute("aria-disabled")).toBe("true");
  await act(async () => word.click());
  expect(created).toBe(0);
  await show(<Form ready onCreate={create} />);
  await press("Create");
  expect(created).toBe(1);
});
