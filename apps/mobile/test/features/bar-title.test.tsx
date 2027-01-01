import { describe, expect, test } from "bun:test";
import { AtFoot } from "../foot";
import { styleOf } from "../native";
import { controls, pressable, seedState, show } from "../render";

const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { MenuHost } = await import("../../src/features/menu/MenuHost");

/** Your photo at the bar's end: 36 wide, 20 from the edge. */
const PHOTO = 20 + 36;

// With less than some 20 points between what starts a bar and what ends it, an iPhone puts both away in a "…" of its
// own: the menu, the workspace's name and the way to Você were gone, and the "…" opened nothing.
describe("a workspace's name longer than the bar", () => {
  for (const width of [375, 402, 440])
    test(`on a screen ${width} wide it ends before your photo, with room between the two`, async () => {
      const state = seedState();
      const org = state.me?.organizations[0];
      if (!org) throw new Error("no workspace in the seed");
      org.name = "Construtora Andrade e Filhos Engenharia";
      await show(
        <AtFoot>
          <MenuHost>
            <ChatsScreen />
          </MenuHost>
        </AtFoot>,
        { state, width },
      );
      const name = controls().find((c) => c.startsWith(`${org.name}, Menu`)) ?? "";
      const { maxWidth, marginLeft } = styleOf(pressable(name)?.parentElement as HTMLElement);
      // The bar holds what it is given 16 in.
      expect(width - PHOTO - (16 + Number(marginLeft) + Number(maxWidth))).toBeGreaterThanOrEqual(20);
    });
});
