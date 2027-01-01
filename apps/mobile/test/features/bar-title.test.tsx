import { describe, expect, test } from "bun:test";
import { styleOf } from "../native";
import { controls, pressable, seedState, show } from "../render";

const { useSharedValue } = await import("react-native-reanimated");
const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { ChoiceTitle } = await import("../../src/features/menu/ChoiceTitle");
const { barParts } = await import("../../src/features/tabs/bar");
const { createBarControl } = await import("../../src/features/tabs/control");
const { useBarMotion } = await import("../../src/features/tabs/use-bar-motion");
const { TabFoot } = await import("../../src/ui/tab-foot");

const control = createBarControl();
const parts = barParts("ios", 34);

/** Conversas on a phone: "New" is in the bar at its foot, so your photo alone ends the one at its top. */
function Home() {
  const { foot } = useBarMotion(control, parts, false);
  return (
    <TabFoot.Provider value={{ node: null, height: 0, bar: foot }}>
      <ChatsScreen />
    </TabFoot.Provider>
  );
}

/** Two agents picked to come back, in German: the word that ends the bar is as long as it gets. */
function Picked() {
  return <ChoiceTitle y={useSharedValue(0)} title="2 ausgewählt" action="Wiederherstellen" onClose={() => {}} />;
}

/** How wide an iPhone is, and what its bar keeps at each side: read off the Simulator. */
const IPHONES = [
  [375, 16],
  [402, 16],
  [420, 20],
  [440, 20],
] as const;
/** Where the list's pictures start and its controls end. */
const EDGE = 20;

// With less than some 16 points between the two, an iPhone puts what starts a bar and what ends it away in a "…" of its
// own: the menu, the workspace's name and the way to Você were gone, and the "…" opened nothing.
describe("a workspace's name longer than the bar", () => {
  for (const [width, side] of IPHONES)
    test(`on a screen ${width} wide it starts on the list's edge and leaves your photo its room`, async () => {
      const state = seedState();
      const org = state.me?.organizations[0];
      if (!org) throw new Error("no workspace in the seed");
      org.name = "Construtora Andrade e Filhos Engenharia";
      await show(<Home />, { state, width });
      const name = controls().find((c) => c.startsWith(org.name)) ?? "";
      const { maxWidth, marginLeft } = styleOf(pressable(name)?.parentElement as HTMLElement);
      const starts = side + Number(marginLeft);
      expect(starts).toBe(EDGE);
      const you = styleOf(pressable("You") as HTMLElement);
      expect(width - side - Number(you.width) - starts - Number(maxWidth)).toBeGreaterThanOrEqual(16);
      expect(side + Number(you.paddingEnd)).toBe(EDGE);
    });
});

test("the count of what is picked leaves a long word at the bar's end its room", async () => {
  await show(<Picked />, { width: 375 });
  const { maxWidth, marginLeft } = styleOf(pressable("Cancel")?.parentElement as HTMLElement);
  // Sixteen letters of some 8 points each, and the 24 that the system's button has around a word.
  const button = 16 * 8 + 24;
  expect(375 - 16 - button - (16 + Number(marginLeft) + Number(maxWidth))).toBeGreaterThanOrEqual(16);
});
