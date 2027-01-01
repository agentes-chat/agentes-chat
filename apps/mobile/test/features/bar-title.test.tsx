import { afterEach, describe, expect, test } from "bun:test";
import { styleOf } from "../native";
import { controls, on, pressable, seedState, show } from "../render";

const { Platform } = await import("react-native");
const { useSharedValue } = await import("react-native-reanimated");
const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { DriveScreen } = await import("../../src/features/drive/DriveScreen");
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

/** Two agents picked to come back, and the word that ends the bar. */
function Picked({ action }: { action: string }) {
  return <ChoiceTitle y={useSharedValue(0)} title="2 selecionados" action={action} onClose={() => {}} />;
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

describe("on an iPad, whose bar keeps 10 at each side", () => {
  afterEach(() => void Object.assign(Platform, { isPad: false }));

  test("a place's name and your photo stand as far from its sides as on an iPhone", async () => {
    Object.assign(Platform, { isPad: true });
    await show(<DriveScreen />, { width: 744 });
    const name = styleOf(on().getByRole("heading", { name: "Drive" }));
    expect(10 + Number(name.marginLeft)).toBe(EDGE);
    expect(10 + Number(styleOf(pressable("You") as HTMLElement).paddingEnd)).toBe(EDGE);
  });
});

describe("the count of what is picked", () => {
  /** The narrowest iPhone's bar ends here. */
  const END = 375 - 16;
  /** The × and the gap after it. */
  const LEAD = 32;
  /** Where the count may end beside that word, and how wide it may be. */
  const count = async (action: string) => {
    await show(<Picked action={action} />, { width: 375 });
    const close = pressable("Cancel");
    const { marginLeft, maxWidth } = styleOf(close?.parentElement as HTMLElement);
    const { paddingRight } = styleOf(close?.nextElementSibling as HTMLElement);
    return { ends: 16 + Number(marginLeft) + Number(maxWidth), room: Number(maxWidth) - LEAD - Number(paddingRight) };
  };

  // As wide as the system draws the button around each: read off the Simulator.
  for (const [action, button] of [
    ["Restaurar", 106],
    ["Wiederherstellen", 162],
  ] as const)
    test(`leaves "${action}" its room at the bar's end`, async () => {
      expect(END - button - (await count(action)).ends).toBeGreaterThanOrEqual(16);
    });

  test("is whole beside a short word on the narrowest iPhone", async () => {
    // "2 selecionados" in the bar's type, read off the Simulator.
    expect((await count("Restaurar")).room).toBeGreaterThanOrEqual(175);
  });
});
