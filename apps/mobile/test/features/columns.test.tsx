import { describe, expect, test } from "bun:test";
import { useCallback } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { AtFoot } from "../foot";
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
const { Button } = await import("../../src/ui/Button");
const { router } = await import("../../src/ui/navigation");

/** The iPhone Duo open: on its side both fit, upright the page has the whole window. */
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
      {["Eng", "Design"].map((name) => (
        <Button key={name} variant="secondary" label={`Open ${name}`} onPress={() => router.push(`/chat/${name}`)} />
      ))}
      <Button variant="secondary" label="Read what Ada asks" onPress={() => router.push("/approval/a1")} />
    </>
  );
}

function Chat() {
  const { channelId } = useLocalSearchParams<{ channelId: string }>();
  const files = () => router.push("/files");
  return (
    <>
      <PushedHeader
        title={channelId}
        actions={[{ icon: "drive", sf: "folder", label: `Files of ${channelId}`, onPress: files }]}
      />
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
  await show(
    <Stacked
      first={<PlacesSeat navigation={alone}>{places}</PlacesSeat>}
      screens={{ "/chat/[channelId]": Chat, "/files": Files }}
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
const list = () => pressable("Open Eng") !== null;

describe("a large window in columns (ADR 0212)", () => {
  test("with nothing open the page says where what you open comes", async () => {
    await open(SIDE);
    expect(words()).toContain("What you open shows up here.");
    expect(list()).toBe(true);
    await press("Open Eng");
    expect(words()).not.toContain("What you open shows up here.");
    expect(page()).toBe("Eng");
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
    expect(words()).toContain("What you open shows up here.");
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
    // What is over the page goes back to it: the list's button is the page's alone.
    expect(pressable("Hide the list")).toBeNull();
    await swipeBack();
    expect(page()).toBe("Eng");
  });

  test("open upright, the list comes over the page and leaves once something is picked", async () => {
    await open(UPRIGHT);
    expect(list()).toBe(true);
    await press("Open Eng");
    expect(page()).toBe("Eng");
    expect(list()).toBe(false);
    await press("Show the list");
    expect(list()).toBe(true);
    await press("Open Design");
    expect(page()).toBe("Design");
    expect(list()).toBe(false);
  });

  test("the list called over the page leaves with a tap on the page, which stays as it was", async () => {
    await open(UPRIGHT);
    await press("Open Eng");
    await press("Show the list");
    const [beside] = on().getAllByRole("button", { name: "Hide the list" });
    await press(beside as HTMLElement);
    expect(list()).toBe(false);
    expect(page()).toBe("Eng");
  });

  test("what the + offers in the list is over once the person goes on with the page", async () => {
    const places = (
      <>
        <Places />
        <AtFoot />
      </>
    );
    const offers = () => pressable("Task") !== null;
    await open(SIDE, places);
    await press("Open Eng");
    await press("New");
    expect(offers()).toBe(true);
    await press("See the files of Eng");
    expect(offers()).toBe(false);
    // With the page under the list, a tap on it puts the list away: called again, it comes with nothing over it.
    await open(UPRIGHT, places);
    await press("Open Eng");
    await press("Show the list");
    await press("New");
    const [under] = on().getAllByRole("button", { name: "Hide the list" });
    await press(under as HTMLElement);
    // A finger from the page's edge.
    await act(async () => columns.show(true));
    expect(list()).toBe(true);
    expect(offers()).toBe(false);
  });

  test("put away beside the page, the list stays away for the next one opened, until it is called", async () => {
    await open(SIDE);
    await press("Open Eng");
    await press("Hide the list");
    expect(list()).toBe(false);
    await press("See the files of Eng");
    await swipeBack();
    expect(list()).toBe(false);
    await press("Show the list");
    expect(list()).toBe(true);
  });

  test("the places go on hearing that they are in sight while the page beside them is open", async () => {
    await open(SIDE);
    await press("Open Eng");
    expect(heard).toEqual(["in sight"]);
    await press("Hide the list");
    expect(heard).toEqual(["in sight", "gone"]);
    await press("Show the list");
    expect(heard).toEqual(["in sight", "gone", "in sight"]);
  });

  test("of two notices about one conversation, only the one opened is marked in the inbox beside it", async () => {
    const { ActivityScreen } = await import("../../src/features/activity/ActivityScreen");
    const state = seedState();
    const source = { channelId: ENG_ID };
    const actors = [{ type: "user" as const, id: "u-joao" }];
    state.notifications = ["First", "Second"].map((text) =>
      notification({ id: text, source, actors, latest: { text } }),
    );
    const marked = () =>
      on()
        .getAllByRole("button")
        .filter((row) => row.getAttribute("aria-selected") === "true")
        .map((row) => row.getAttribute("aria-label"));
    await open(SIDE, <ActivityScreen />, state);
    expect(marked()).toEqual([]);
    await press(/Second/);
    expect(page()).toBe(ENG_ID);
    expect(marked()).toEqual([expect.stringContaining("Second")]);
  });
});
