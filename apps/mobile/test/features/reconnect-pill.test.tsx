import { expect, jest, test } from "bun:test";
import { act, type ReactNode, useState } from "react";
import { notification } from "../../../web/test/fakes/notifications";
import { openChat, sockets } from "../chat";
import { ADA_ID } from "../render";

const { back, given, Stacked, styleOf } = await import("../native");
const { router } = await import("expo-router");
const { StyleSheet, View } = await import("react-native");
const { SafeAreaInsetsContext, useSafeAreaInsets } = await import("react-native-safe-area-context");
const { CallTop } = await import("../../src/features/calls/CallBar");
const { NoticeIsland } = await import("../../src/features/island/NoticeIsland");
const { island } = await import("../../src/features/island/island");
const { ReconnectPill } = await import("../../src/features/shared/ReconnectPill");
const { PlaceSky } = await import("../../src/sky/PlaceSky");
const { Sheet, SheetTitle, Text } = await import("../../src/ui");

const pass = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));
/** A page's own header, as far from the top of its box as the clock asks. */
const Page = () => (
  <View testID="page" style={{ paddingTop: useSafeAreaInsets().top }}>
    <Text>The page's head</Text>
  </View>
);
/** What `CallTop` draws around the pages on a phone whose clock takes `CLOCK` points. */
const CLOCK = 47;
const Pages = ({ children = <Page /> }: { children?: ReactNode }) => (
  <SafeAreaInsetsContext.Provider value={{ top: CLOCK, right: 0, bottom: 0, left: 0 }}>
    <CallTop inside>{children}</CallTop>
  </SafeAreaInsetsContext.Provider>
);
const page = () => document.querySelector('[data-testid="page"]') as Element;
const clear = () => StyleSheet.flatten(given.get(page())?.style)?.paddingTop;
const lines = () => [...document.querySelectorAll("[role=alert]")];
/** Whether a line's words are in sight and heard. */
const said = (line: Element) =>
  styleOf(line).opacity !== 0 && given.get(line)?.importantForAccessibility !== "no-hide-descendants";
const before = (a: Element, b: Element | null) =>
  Boolean(b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

test("a dropped connection is a line over the page, or in an open sheet's head while there is one, and both have their place back once it returns", async () => {
  let open: (on: boolean) => void = () => undefined;
  const Asks = () => {
    const [on, set] = useState(true);
    open = set;
    return (
      <Sheet open={on} onClose={() => {}}>
        <SheetTitle title="Send the answer?" />
      </Sheet>
    );
  };
  await openChat({
    over: (
      <>
        <ReconnectPill />
        <Pages />
        <Asks />
      </>
    ),
  });
  expect(clear()).toBe(CLOCK);
  jest.useFakeTimers();
  try {
    await act(async () => sockets.at(-1)?.drop());
    await pass(119_000);
    expect(lines()).toEqual([]);
    await pass(1_000);
    const [over, inSheet, ...more] = lines() as [Element, Element];
    expect(more).toEqual([]);
    for (const line of [over, inSheet]) expect(line.textContent).toContain("Reconnecting");
    // The line takes the clock's room, and the page starts under it.
    expect(before(over, page())).toBe(true);
    expect(clear()).toBe(0);
    const sheet = document.querySelector("[role=dialog]");
    expect(sheet?.contains(inSheet)).toBe(true);
    expect(before(inSheet, sheet?.querySelector("[role=heading]") ?? null)).toBe(true);
    // Nothing lies over what the sheet asks.
    expect(document.querySelector("[data-over-sheets]")).toBeNull();
    // Said once: the page keeps the line's room, so it stays where it is as the sheet goes, and has the words back.
    expect([over, inSheet].map(said)).toEqual([false, true]);
    await act(async () => open(false));
    await pass(1);
    expect(lines().map((line) => [line === over, said(line)])).toEqual([[true, true]]);
    expect(clear()).toBe(0);

    await act(async () => sockets.at(-1)?.open());
    expect(lines()).toEqual([]);
    expect(clear()).toBe(CLOCK);
  } finally {
    jest.useRealTimers();
  }
});

test("a page pushed over a screen that keeps a sheet open has the words, and the sheet has them back", async () => {
  const Asks = () => (
    <Sheet open onClose={() => {}}>
      <SheetTitle title="Send the answer?" />
    </Sheet>
  );
  await openChat({
    over: (
      <>
        <ReconnectPill />
        <Pages>
          <Stacked first={<Asks />} screens={{ "/next": Page }} />
        </Pages>
      </>
    ),
  });
  jest.useFakeTimers();
  try {
    await act(async () => sockets.at(-1)?.drop());
    await pass(120_000);
    const now = () => lines().map((line) => [line.closest("[role=dialog]") ? "sheet" : "page", said(line)]);
    const sheet = [
      ["page", false],
      ["sheet", true],
    ];
    expect(now()).toEqual(sheet);
    await act(async () => router.push("/next" as never));
    expect(now()).toContainEqual(["page", true]);
    await act(async () => back());
    expect(now()).toEqual(sheet);
  } finally {
    await act(async () => sockets.at(-1)?.open());
    jest.useRealTimers();
  }
});

test("the reminder of what waits goes down with the page's header, and back", async () => {
  const waits = notification({
    id: "w1",
    kind: "agent_question",
    waiting: true,
    actors: [{ type: "agent", id: ADA_ID }],
  });
  await openChat({
    over: (
      <>
        <NoticeIsland />
        <ReconnectPill />
        <Pages />
      </>
    ),
  });
  const reminder = () => {
    const small = [...document.querySelectorAll("[role=button][aria-label*='Ada']")].at(-1);
    for (let at: Element | null | undefined = small; at; at = at.parentElement) {
      const { position, top } = StyleSheet.flatten(given.get(at)?.style) ?? {};
      if (position === "absolute" && typeof top === "number") return top;
    }
    throw new Error("placed nowhere");
  };
  jest.useFakeTimers();
  try {
    await act(async () => island.arrive(waits));
    await act(async () => island.putAway());
    const rests = reminder();
    await act(async () => sockets.at(-1)?.drop());
    await pass(120_000);
    let line: Element | null | undefined = lines()[0];
    while (line && !given.get(line)?.onLayout) line = line.parentElement;
    await act(async () => given.get(line as Element)?.onLayout({ nativeEvent: { layout: { height: CLOCK + 34 } } }));
    expect(reminder()).toBe(rests + 34);
    await act(async () => sockets.at(-1)?.open());
    expect(reminder()).toBe(rests);
  } finally {
    jest.useRealTimers();
    await act(async () => island.dismiss(waits.id));
  }
});

test("over a page with a sky the line's goes up with the page's, and the bar's own comes in there as in the bar", async () => {
  const y = { value: 0 };
  const at = { y, bar: 44, head: { value: 64 } } as unknown as Parameters<typeof PlaceSky>[0]["at"];
  await openChat({
    over: (
      <>
        <ReconnectPill />
        <Pages>
          <PlaceSky at={at} />
        </Pages>
      </>
    ),
  });
  jest.useFakeTimers();
  try {
    await act(async () => sockets.at(-1)?.drop());
    await pass(120_000);
    const ground = lines()[0]?.previousElementSibling as Element;
    const [goes, bar] = [...ground.children] as [Element, Element];
    expect(styleOf(goes).transform).toEqual([{ translateY: -0 }]);
    expect(styleOf(bar).opacity).toBe(0);
    y.value = 300;
    expect(styleOf(goes).transform).toEqual([{ translateY: -300 }]);
    expect(styleOf(bar)).toMatchObject({ opacity: 1, transform: [{ translateY: 0 }] });
  } finally {
    await act(async () => sockets.at(-1)?.open());
    jest.useRealTimers();
  }
});
