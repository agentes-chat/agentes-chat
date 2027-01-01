import { afterEach, describe, expect, test } from "bun:test";
import { AtFoot } from "../foot";
import { styleOf } from "../native";
import { controls, pressable, seedState, show } from "../render";

const { Platform } = await import("react-native");
const { useSharedValue } = await import("react-native-reanimated");
const { SafeAreaInsetsContext } = await import("react-native-safe-area-context");
const { AreaContext, ListContext } = await import("../../src/ui/area");
const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { ChoiceTitle } = await import("../../src/features/menu/ChoiceTitle");
const { MenuHost } = await import("../../src/features/menu/MenuHost");

/** Two agents picked to come back, and the word that ends the bar. */
function Picked({ action }: { action: string }) {
  return <ChoiceTitle y={useSharedValue(0)} title="2 selecionados" action={action} onClose={() => {}} />;
}

/**
 * A window, what the system keeps of it, and where its bar starts and ends for what stands in it: read off the
 * Simulator. `photo`: where yours ends, over the end of what the list holds, or by the clock on the bar's own line.
 * `air`: what it was seen to need between the two (16 unless said). `list`: how wide that is beside an open page, and
 * the most it gets.
 */
const WINDOWS = [
  { of: "an iPhone 375 wide", width: 375, bar: [16, 359], photo: 355 },
  { of: "an iPhone 402 wide", width: 402, bar: [16, 386], photo: 382 },
  { of: "an iPhone Air", width: 420, bar: [20, 400], photo: 400 },
  { of: "an iPhone Pro Max", width: 440, bar: [20, 420], photo: 420 },
  { of: "a closed iPhone Duo", width: 466, height: 678, right: 84, top: 0, bar: [20, 382], photo: 362 },
  { of: "an iPhone Duo open upright", width: 669, height: 951, top: 82, bar: [20, 525], photo: 521, air: 28 },
  {
    of: "an iPhone Duo open upright, beside a page",
    width: 669,
    height: 951,
    top: 82,
    list: { width: 284, most: 669 },
    bar: [16, 268],
    photo: 264,
  },
  {
    of: "an iPhone Duo open on its side, beside a page",
    width: 951,
    height: 669,
    top: 0,
    list: { width: 364, most: 951 },
    bar: [16, 348],
    photo: 344,
    air: 28,
  },
  { of: "an iPad mini", isPad: true, width: 744, height: 1133, top: 32, bar: [10, 734], photo: 724, air: 28 },
];

// With too little air between the two, an iPhone puts what starts a bar and what ends it away in a "…" of its own: the
// menu, the workspace's name and the way to Você were gone, and the "…" opened nothing.
describe("a workspace's name longer than the bar", () => {
  afterEach(() => void Object.assign(Platform, { isPad: false }));

  for (const {
    of,
    isPad = false,
    width,
    height = 874,
    right = 0,
    top = 62,
    list = null,
    bar,
    photo,
    air = 16,
  } of WINDOWS)
    test(`on ${of} it starts on the list's edge and leaves your photo its room`, async () => {
      const [start = 0, end = 0] = bar;
      const state = seedState();
      const org = state.me?.organizations[0];
      if (!org) throw new Error("no workspace in the seed");
      org.name = "Construtora Andrade e Filhos Engenharia";
      Object.assign(Platform, { isPad });
      await show(
        <SafeAreaInsetsContext.Provider value={{ top, left: 0, right, bottom: 34 }}>
          <AreaContext.Provider value={list}>
            <ListContext.Provider value={list !== null}>
              <AtFoot>
                <MenuHost>
                  <ChatsScreen />
                </MenuHost>
              </AtFoot>
            </ListContext.Provider>
          </AreaContext.Provider>
        </SafeAreaInsetsContext.Provider>,
        { state, width, height },
      );
      const name = controls().find((c) => c.startsWith(`${org.name}, Menu`)) ?? "";
      const { maxWidth, marginLeft } = styleOf(pressable(name)?.parentElement as HTMLElement);
      const you = styleOf(pressable("You")?.firstElementChild as HTMLElement);
      expect({ name: start + Number(marginLeft), photo: end - Number(you.paddingEnd) }).toEqual({ name: 20, photo });
      expect(end - Number(you.width) - (20 + Number(maxWidth))).toBeGreaterThanOrEqual(air);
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
