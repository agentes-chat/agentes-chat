import { expect, mock, test } from "bun:test";
import type { ComponentProps } from "react";
import { connect, drag, layOut, pansOf, push, sayHeld, sockets, touchMic } from "./chat";
import { on, show } from "./render";

const { Pressable, Text, TextInput, View } = await import("react-native");
const gestures = await import("react-native-gesture-handler");
const { GestureDetector, useCompetingGestures, useExclusiveGestures, useLongPressGesture } = gestures;
const { Gesture, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } = gestures;

const Part = ({ name, gesture }: { name: string; gesture: ComponentProps<typeof GestureDetector>["gesture"] }) => (
  <>
    <TextInput accessibilityLabel="Message" multiline />
    <GestureDetector gesture={gesture}>
      <Pressable accessibilityRole="button" accessibilityLabel={name} />
    </GestureDetector>
  </>
);
const button = (name: string) => on().getByRole("button", { name });
const took = mock();

test("with no socket open, nothing can be told to the app", async () => {
  sockets.length = 0;
  await expect(push({ type: "ready" })).rejects.toThrow("the app opened no socket");
  await expect(connect("c-1")).rejects.toThrow("the app opened no socket");
});

test("a part that never asks for its size is not laid out", async () => {
  await show(<Text>Due today</Text>);
  expect(() => layOut(on().getByText("Due today"), { width: 10 })).toThrow('nothing asks for the size of "Due today"');
  await show(<View accessibilityLabel="Card" onLayout={took} />);
  took.mockClear();
  layOut(on().getByLabelText("Card"), { width: 10 });
  expect(took).toHaveBeenCalledTimes(1);
});

test.each([true, false])("a hold that is on (%p) is held, one that is off is not", async (enabled) => {
  const Send = () => <Part name="Send" gesture={useLongPressGesture({ enabled, onActivate: took })} />;
  const Mic = () => <Part name="Hold to record" gesture={usePanGesture({ enabled, onBegin: took })} />;
  for (const [ui, hold, off] of [
    [<Send key="s" />, () => sayHeld("Hi"), "holding Send does nothing here"],
    [<Mic key="m" />, touchMic, "holding the microphone does nothing here"],
  ] as const) {
    took.mockClear();
    await show(ui);
    if (enabled) await hold();
    else await expect(hold()).rejects.toThrow(off);
    expect(took).toHaveBeenCalledTimes(enabled ? 1 : 0);
  }
});

test("a drag reaches its pan however the part shares its gestures", async () => {
  const Shared = () => {
    const pan = usePanGesture({ activeOffsetX: [-10, 10], onActivate: took });
    const tap = useTapGesture({});
    const hold = useLongPressGesture({});
    const moves = useSimultaneousGestures(usePinchGesture({}), pan);
    return <Part name="Picture" gesture={useCompetingGestures(hold, useExclusiveGestures(tap, moves))} />;
  };
  await show(<Shared />);
  took.mockClear();
  expect(pansOf(button("Picture"))).toHaveLength(1);
  expect(await drag(button("Picture"), 5)).toBeNull();
  expect(await drag(button("Picture"), 20)).not.toBeNull();
  expect(took).toHaveBeenCalledTimes(1);
});

test("a drag on a gesture nothing stands in for fails by its name, instead of finding no one to take it", async () => {
  await show(<Part name="Row" gesture={Gesture.Pan()} />);
  await expect(drag(button("Row"), 20)).rejects.toThrow('"Gesture.enabled" has no stand-in');
});
