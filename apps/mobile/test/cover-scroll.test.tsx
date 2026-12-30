import { expect, test } from "bun:test";
import { act } from "react";
import type { SharedValue } from "react-native-reanimated";
import { animate } from "./native";
import { show } from "./render";

const { useCoverScroll } = await import("../src/ui/cover");
const { useState } = await import("react");

let y: SharedValue<number>;
let scrolledTo: (offset: number) => void;
let setBar: (bar: number) => void;
function List() {
  const [bar, set] = useState(116);
  const scroll = useCoverScroll(bar);
  setBar = set;
  y = scroll.y;
  scrolledTo = (offset) =>
    (scroll.onScroll as unknown as (e: object) => void)({ nativeEvent: { contentOffset: { y: offset } } });
  return null;
}

test("a list at its top is still there when it goes to a shorter bar before the page has heard of that bar", async () => {
  await show(<List />);
  scrolledTo(-54);
  await act(async () => setBar(54));
  animate();
  expect(y.value).toBe(0);
  // One scrolled down stays where it says it is.
  scrolledTo(100);
  expect(y.value).toBe(154);
  await act(async () => setBar(116));
  animate();
  expect(y.value).toBe(154);
});
