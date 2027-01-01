import { afterEach, describe, expect, test } from "bun:test";
import { useCallback, useLayoutEffect } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { drag } from "../chat";
import { AtFoot } from "../foot";
import { busy, motion, spokenActions } from "../native";
import {
  ENG_ID,
  type FakeState,
  on,
  phone,
  press,
  pressable,
  Stacked,
  seedState,
  show,
  swipeBack,
  words,
} from "../render";
import { notification } from "./fixtures";

const { useFocusEffect } = await import("expo-router/react-navigation");
const { useLocalSearchParams } = await import("expo-router");
const { Columns } = await import("../../src/features/columns/Columns");
const { PlacesSeat } = await import("../../src/features/columns/Ground");
const { columns } = await import("../../src/features/columns/store");
const { PushedHeader } = await import("../../src/features/shared/parts");
const { useBarRun, useContentWidth } = await import("../../src/ui/area");
const { Button } = await import("../../src/ui/Button");
const { Text } = await import("../../src/ui/Text");
const { router } = await import("../../src/ui/navigation");

/** The iPhone Duo open: on its side both fit always, upright the place has the whole window until something is opened. */
const SIDE = 951;
const UPRIGHT = 669;

/** What the places heard of being in sight or not, in order. */
let heard: string[] = [];
function Places() {
  useFocusEffect(
    useCallback(() => {
      heard.push("in sight");
      return () => void heard.push("gone");
    }, []),
  );
  return (
    <>
      <Text>{`The places: ${useContentWidth()}.`}</Text>
      <Text>{`The bar: ${useBarRun().to}.`}</Text>
      {["Eng", "Design"].map((name) => (
        <Button key={name} variant="secondary" label={`Open ${name}`} onPress={() => router.push(`/chat/${name}`)} />
      ))}
      <Button variant="secondary" label="Read what Ada asks" onPress={() => router.push("/approval/a1")} />
    </>
  );
}

/** Every width the page was laid out at, in order. */
let laid: number[] = [];
function Chat() {
  const { channelId } = useLocalSearchParams<{ channelId: string }>();
  const files = () => router.push("/files");
  const width = useContentWidth();
  useLayoutEffect(() => void laid.push(width), [width]);
  return (
    <>
      <PushedHeader
        title={channelId}
        actions={[{ icon: "drive", sf: "folder", label: `Files of ${channelId}`, onPress: files }]}
      />
      <Text>{`The page: ${width}.`}</Text>
      <Button variant="secondary" label={`See the files of ${channelId}`} onPress={files} />
    </>
  );
}

function Files() {
  return (
    <>
      <PushedHeader title="Files" />
      <Button variant="secondary" label="Upload" onPress={() => {}} />
    </>
  );
}

const alone = { isFocused: () => true, addListener: () => () => {} };

async function open(width: number, places = <Places />, state: FakeState = seedState()) {
  heard = [];
  laid = [];
  await show(
    <Stacked
      first={<PlacesSeat navigation={alone}>{places}</PlacesSeat>}
      screens={{ "/chat/[channelId]": Chat, "/files": Files, "/folder/[id]": Files }}
      layout={(stack) => <Columns {...stack} />}
    />,
    { state, width, height: width === SIDE ? 669 : 951 },
  );
}
/** The conversation the page shows; null with nothing open, or something over it. */
const page = () =>
  pressable(/^See the files of /)
    ?.getAttribute("aria-label")
    ?.split(" ")
    .at(-1) ?? null;
/** The list may be touched. */
const list = () => pressable("Open Eng") !== null;
const divider = () => on().queryByRole("slider", { name: "List width" });
const ground = () => words().includes("What you open shows up here.");
/** How wide each has its part of the window, and the list's bar for what stands in it. */
const wide = (what: "places" | "bar" | "page") => Number(new RegExp(`The ${what}: (\\d+)`).exec(words())?.[1]);
/** The divider tapped, or under a finger that goes so far to the right and lets go, or told by a screen reader. */
const tap = () => press(divider() as HTMLElement);
const pull = async (by: number) => {
  const held = await drag(divider() as HTMLElement, by);
  await held?.lift();
};
const say = (action: string) => act(async () => spokenActions.get(divider() as HTMLElement)?.run(action));

afterEach(() => {
  motion.less = true;
});

describe("a large window in columns (ADR 0212)", () => {
  for (const [way, width] of [
    ["upright", UPRIGHT],
    ["on its side", SIDE],
  ] as const)
    test(`${way}, what is opened comes beside the list, with a divider only while it is open`, async () => {
      await open(width);
      expect(divider()).toBeNull();
      // Where both always fit, the page's side says what it is for. Else the places have it all meanwhile.
      expect(ground()).toBe(width === SIDE);
      if (width === UPRIGHT) expect(wide("places")).toBe(UPRIGHT);
      await press("Open Eng");
      expect(page()).toBe("Eng");
      expect(list()).toBe(true);
      expect(wide("places") + wide("page")).toBe(width);
      expect(divider()).not.toBeNull();
      await swipeBack();
      expect(page()).toBeNull();
      expect(list()).toBe(true);
      expect(divider()).toBeNull();
    });

  test("what is picked in the list takes the page's place, and what stood over that page goes with it", async () => {
    await open(SIDE);
    await press("Open Eng");
    await press("Open Design");
    expect(page()).toBe("Design");
    await press("See the files of Design");
    expect(pressable("Upload")).not.toBeNull();
    await press("Open Eng");
    expect(page()).toBe("Eng");
    // Nothing is left under it: going back closes the page.
    await swipeBack();
    expect(page()).toBeNull();
    expect(divider()).toBeNull();
  });

  test("a sheet asked for in the list comes over the page, which stays under it", async () => {
    await open(SIDE);
    await press("Open Eng");
    await press("Read what Ada asks");
    expect(phone.opened.at(-1)).toBe("/approval/a1");
    expect(page()).toBe("Eng");
  });

  test("the page's own button opens over the page, though the last touch was in the list", async () => {
    await open(SIDE);
    await press("Open Eng");
    await press("Files of Eng");
    expect(pressable("Upload")).not.toBeNull();
    await swipeBack();
    expect(page()).toBe("Eng");
  });

  test("a tap on the divider puts the list away, for the next page too, and brings it back", async () => {
    await open(UPRIGHT);
    await press("Open Eng");
    await tap();
    expect(list()).toBe(false);
    expect(wide("page")).toBe(UPRIGHT);
    await press("See the files of Eng");
    await swipeBack();
    expect(list()).toBe(false);
    await swipeBack();
    // With nothing open the place is there whole.
    expect(list()).toBe(true);
    await press("Open Design");
    expect(list()).toBe(false);
    await tap();
    expect(list()).toBe(true);
    expect(page()).toBe("Design");
  });

  test("put away and called back, the page is laid out again once each way, never as it will be there and back", async () => {
    motion.less = false;
    await open(SIDE);
    await press("Open Eng");
    const beside = wide("page");
    const moved = async () => {
      laid = [];
      const arrives = busy();
      await tap();
      const onItsWay = [...laid];
      await act(async () => arrives());
      return { onItsWay, in: laid };
    };
    // The list away, it has its new width at once. The list back, once it is there.
    expect(await moved()).toEqual({ onItsWay: [SIDE], in: [SIDE] });
    expect(await moved()).toEqual({ onItsWay: [], in: [beside] });
  });

  test("dragged, the divider gives the list its width, puts it away past its least and closes the page at the far side", async () => {
    await open(SIDE);
    await press("Open Eng");
    const was = wide("places");
    await pull(40);
    const given = wide("places");
    expect(given - was).toBeGreaterThan(30);
    expect(wide("page")).toBe(SIDE - given);
    await pull(-was);
    expect(list()).toBe(false);
    await tap();
    expect(wide("places")).toBe(given);
    await pull(480);
    expect(page()).toBeNull();
    expect(list()).toBe(true);
    await press("Open Design");
    expect(wide("places")).toBe(given);
  });

  test("what stands in the list's bar fits at its narrowest while a finger has the divider", async () => {
    await open(SIDE);
    await press("Open Eng");
    const was = { places: wide("places"), bar: wide("bar") };
    expect(was.bar).toBeLessThan(was.places);
    const held = await drag(divider() as HTMLElement, -60);
    expect(wide("bar")).toBeLessThan(was.places - 60);
    await held?.lift();
    // Let go of, the bar has the room of the width it was given.
    expect(wide("places") - wide("bar")).toBeLessThan(40);
  });

  test("as the page goes, what stands in the list's bar has its whole room back only once the list is whole", async () => {
    motion.less = false;
    await open(UPRIGHT);
    await press("Open Eng");
    const column = wide("bar");
    expect(column).toBeLessThan(wide("places"));
    const arrives = busy();
    await act(async () => columns.leaves(columns.get().page?.key ?? "", true));
    const onItsWay = { places: wide("places"), bar: wide("bar") };
    await act(async () => arrives());
    expect(onItsWay).toEqual({ places: UPRIGHT, bar: column });
    expect(wide("bar")).toBeGreaterThan(UPRIGHT / 2);
  });

  test("a screen reader makes the list wider and narrower, and puts it away past its least", async () => {
    await open(SIDE);
    await press("Open Eng");
    const was = wide("places");
    await say("increment");
    expect(wide("places")).toBeGreaterThan(was);
    for (let steps = 0; steps < 12 && list(); steps++) await say("decrement");
    expect(list()).toBe(false);
    await say("increment");
    expect(list()).toBe(true);
  });

  test("what the + offers in the list is over once the person goes on with the page", async () => {
    const offers = () => pressable("Task") !== null;
    await open(
      SIDE,
      <>
        <Places />
        <AtFoot />
      </>,
    );
    await press("Open Eng");
    await press("New");
    expect(offers()).toBe(true);
    await press("See the files of Eng");
    expect(offers()).toBe(false);
  });

  test("the places go on hearing that they are in sight while the page beside them is open", async () => {
    await open(SIDE);
    await press("Open Eng");
    expect(heard).toEqual(["in sight"]);
    await tap();
    expect(heard).toEqual(["in sight", "gone"]);
    await tap();
    expect(heard).toEqual(["in sight", "gone", "in sight"]);
  });

  /** What the list shows as open beside it. */
  const marked = () =>
    on()
      .getAllByRole("button")
      .filter((row) => row.getAttribute("aria-selected") === "true")
      .map((row) => row.getAttribute("aria-label"));

  test("of the Drive's folders, the one open beside them is marked", async () => {
    const { FolderCards } = await import("../../src/features/drive/FolderCards");
    const folders = ["Campaigns", "Photos"].map((name) => ({
      id: name,
      name,
      parentId: null,
      createdBy: { type: "person" as const, id: "u-joao" },
      createdAt: "2026-10-01T12:00:00.000Z",
      updatedAt: "2026-10-01T12:00:00.000Z",
    }));
    await open(SIDE, <FolderCards folders={folders} onHold={() => {}} />);
    expect(marked()).toEqual([]);
    await press("Photos");
    expect(pressable("Upload")).not.toBeNull();
    expect(marked()).toEqual(["Photos"]);
  });

  test("of two notices about one conversation, only the one opened is marked in the inbox beside it", async () => {
    const { ActivityScreen } = await import("../../src/features/activity/ActivityScreen");
    const state = seedState();
    const source = { channelId: ENG_ID };
    const actors = [{ type: "user" as const, id: "u-joao" }];
    state.notifications = ["First", "Second"].map((text) =>
      notification({ id: text, source, actors, latest: { text } }),
    );
    await open(SIDE, <ActivityScreen />, state);
    expect(marked()).toEqual([]);
    await press(/Second/);
    expect(page()).toBe(ENG_ID);
    expect(marked()).toEqual([expect.stringContaining("Second")]);
  });
});
