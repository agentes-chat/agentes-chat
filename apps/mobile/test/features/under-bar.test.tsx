import { expect, mock, test } from "bun:test";
import type { PhoneDevice } from "@agenteschat/client";
import { type ReactNode, useState } from "react";
import { animate, given, styleOf } from "../native";
import { on, phone, press, show, tell } from "../render";

const WINDOW = { top: 62, bottom: 34, left: 0, right: 0 };
/** iOS 26's bar under the status bar, and with none over it. */
const UNDER_STATUS = 116;
const ALONE = 64;

const { HeaderHeightContext } = await import("expo-router/react-navigation");
const safeArea = await import("react-native-safe-area-context");
const { SafeAreaInsetsContext } = safeArea;
const Measured = ({ children }: { children?: ReactNode }) => (
  <SafeAreaInsetsContext.Provider value={WINDOW}>{children}</SafeAreaInsetsContext.Provider>
);
mock.module("react-native-safe-area-context", () => ({ ...safeArea, SafeAreaProvider: Measured }));
type Socket = { readyState: number; onmessage?: (e: { data: string }) => void; send(): void; close(): void };
let socket: Socket | null = null;
mock.module("../../src/lib/socket", () => ({
  createSocketFactory: () => () => {
    socket = { readyState: 1, send: () => {}, close: () => {} };
    return socket;
  },
}));

const { CALL_BAR, holdTopRoom } = await import("../../src/features/calls/bar");
const { PhoneLive } = await import("../../src/features/devices/PhoneLive");
const { UnderBar, useSystemBar } = await import("../../src/features/shared/UnderBar");
const { usePageBar } = await import("../../src/features/shared/usePageBar");
const { barParts } = await import("../../src/features/tabs/bar");
const { createBarControl } = await import("../../src/features/tabs/control");
const { SearchLayer } = await import("../../src/features/tabs/SearchLayer");
const { useBarMotion } = await import("../../src/features/tabs/use-bar-motion");
const { LargeTitleScreen } = await import("../../src/ui/LargeTitleScreen");

/** A page under a call's bar and the connection's, with the system's bar measured at `height`. */
let set = (_: { call?: boolean; band?: boolean; height?: number }) => {};
function App({ children }: { children: ReactNode }) {
  const [now, setNow] = useState({ call: false, band: false, height: UNDER_STATUS });
  set = (next) => setNow((was) => ({ ...was, ...next }));
  return (
    <Measured>
      <UnderBar bar={now.call ? <p>call</p> : null}>
        <UnderBar bar={now.band ? <p>band</p> : null}>
          <HeaderHeightContext.Provider value={now.height}>{children}</HeaderHeightContext.Provider>
        </UnderBar>
      </UnderBar>
    </Measured>
  );
}

test("a page is in its place at once as a bar comes or goes, before the system's bar is measured again", async () => {
  const heights: (number | undefined)[] = [];
  let row = { top: 0, height: 0 };
  function Page() {
    const { height } = useSystemBar();
    row = usePageBar().row;
    if (heights.at(-1) !== height) heights.push(height);
    return null;
  }
  await show(
    <App>
      <Page />
    </App>,
  );
  expect(row).toEqual({ top: WINDOW.top, height: 44 });
  await tell(() => set({ band: true }));
  // The small title stays on the line of the system's buttons, which start lower with no status bar over them.
  expect(row).toEqual({ top: 10, height: 44 });
  await tell(() => set({ height: ALONE }));
  await tell(() => set({ call: true }));
  await tell(() => set({ band: false }));
  await tell(() => set({ call: false }));
  await tell(() => set({ height: UNDER_STATUS }));
  // Come and gone with no measure in between: a page behind another one.
  await tell(() => set({ call: true }));
  await tell(() => set({ call: false }));
  expect(heights).toEqual([UNDER_STATUS, ALONE, UNDER_STATUS, ALONE, UNDER_STATUS]);
  // Whatever the system says next is the height.
  await tell(() => set({ height: 90 }));
  expect(heights.at(-1)).toBe(90);
});

/** The bottom bar's search, over the page. */
function Search() {
  const parts = barParts("ios", WINDOW.bottom);
  const [control] = useState(createBarControl);
  const motion = useBarMotion(control, parts, false);
  return <SearchLayer control={control} motion={motion} parts={parts} />;
}

test.each([
  ["Home", <LargeTitleScreen key="home" title="Home" drawnTitle />, UNDER_STATUS, ALONE],
  ["the search", <Search key="search" />, WINDOW.top + 44, 44],
])("%s scrolled down stays where the person has it as a bar comes or goes", async (_, page, UNDER, FREE) => {
  await show(<App>{page}</App>);
  const list = () =>
    [...document.querySelectorAll("*")].map((el) => given.get(el)).find((p) => p?.contentOffset && p.contentInset);
  expect(list()?.contentOffset.y).toBe(-UNDER);
  const scrolled = (y: number) =>
    tell(() => {
      list()?.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } });
      animate();
    });
  await scrolled(200 - UNDER);
  await tell(() => set({ band: true }));
  expect(list()?.contentInset.top).toBe(FREE);
  expect(list()?.contentOffset.y).toBe(200 - FREE);
  await scrolled(300 - FREE);
  await tell(() => set({ band: false }));
  expect(list()?.contentOffset.y).toBe(300 - UNDER);
});

test("the window a phone is controlled in keeps clear of the clock, which reads on it, under any bar", async () => {
  const device = {
    id: "p",
    name: "Ana's iPhone",
    platform: "ios",
    phoneKind: "device",
    mayUse: true,
    mayManage: true,
    status: { kind: "ready" },
  } as unknown as PhoneDevice;
  await show(
    <App>
      <PhoneLive phone={device} host="Mac mini" />
    </App>,
  );
  await tell(() => socket?.onmessage?.({ data: "/9j/" }));
  await press("Take control");
  const top = () => {
    let at: Element | null = on().getByText("You're in control");
    for (; at; at = at.parentElement) if (styleOf(at).paddingTop !== undefined) return styleOf(at).paddingTop;
    return null;
  };
  expect(top()).toBe(WINDOW.top);
  await tell(() => set({ band: true }));
  expect(top()).toBe(WINDOW.top);
  expect(phone.clock).toBe("dark");
  // A call's bar says a white clock as it comes up, the window's own ground is still behind it.
  let gone = () => {};
  await tell(() => {
    phone.clock = "light";
    gone = holdTopRoom(CALL_BAR);
  });
  await tell(() => set({ call: true }));
  expect(top()).toBe(WINDOW.top);
  expect(phone.clock).toBe("dark");
  await tell(() => gone());
});
