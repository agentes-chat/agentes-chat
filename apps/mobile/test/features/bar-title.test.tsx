import { describe, expect, test } from "bun:test";
import { AtFoot } from "../foot";
import { styleOf } from "../native";
import { controls, pressable, seedState, show } from "../render";

const { SafeAreaInsetsContext } = await import("react-native-safe-area-context");
const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { MenuHost } = await import("../../src/features/menu/MenuHost");

/**
 * A window, what the system keeps of it, and where its bar starts and ends for what stands in it: read off the
 * Simulator. `photo`: where yours ends, over the end of what the list holds, or by the clock on the bar's own line.
 */
const WINDOWS = [
  { of: "an iPhone 375 wide", width: 375, bar: [16, 359], photo: 355 },
  { of: "an iPhone 402 wide", width: 402, bar: [16, 386], photo: 382 },
  { of: "an iPhone Air", width: 420, bar: [20, 400], photo: 400 },
  { of: "an iPhone Pro Max", width: 440, bar: [20, 420], photo: 420 },
  { of: "a closed iPhone Duo", width: 466, height: 678, right: 84, top: 0, bar: [20, 382], photo: 362 },
  { of: "an iPhone Duo open upright", width: 669, height: 951, top: 82, bar: [20, 525], photo: 521 },
];

// With less than some 16 points between the two, an iPhone puts what starts a bar and what ends it away in a "…" of its
// own: the menu, the workspace's name and the way to Você were gone, and the "…" opened nothing.
describe("a workspace's name longer than the bar", () => {
  for (const { of, width, height = 874, right = 0, top = 62, bar, photo } of WINDOWS)
    test(`on ${of} it starts on the list's edge and leaves your photo its room`, async () => {
      const [start = 0, end = 0] = bar;
      const state = seedState();
      const org = state.me?.organizations[0];
      if (!org) throw new Error("no workspace in the seed");
      org.name = "Construtora Andrade e Filhos Engenharia";
      await show(
        <SafeAreaInsetsContext.Provider value={{ top, left: 0, right, bottom: 34 }}>
          <AtFoot>
            <MenuHost>
              <ChatsScreen />
            </MenuHost>
          </AtFoot>
        </SafeAreaInsetsContext.Provider>,
        { state, width, height },
      );
      const name = controls().find((c) => c.startsWith(`${org.name}, Menu`)) ?? "";
      const { maxWidth, marginLeft } = styleOf(pressable(name)?.parentElement as HTMLElement);
      const you = styleOf(pressable("You")?.firstElementChild as HTMLElement);
      expect({ name: start + Number(marginLeft), photo: end - Number(you.paddingEnd) }).toEqual({ name: 20, photo });
      expect(end - Number(you.width) - (20 + Number(maxWidth))).toBeGreaterThanOrEqual(16);
    });
});
