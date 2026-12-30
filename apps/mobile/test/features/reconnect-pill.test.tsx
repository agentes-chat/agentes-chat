import { expect, jest, test } from "bun:test";
import { act } from "react";
import { notification } from "../../../web/test/fakes/notifications";
import { openChat, sockets } from "../chat";
import { ADA_ID, toPress } from "../render";

const { given } = await import("../native");
const { StyleSheet } = await import("react-native");
const { NoticeIsland } = await import("../../src/features/island/NoticeIsland");
const { island } = await import("../../src/features/island/island");
const { ReconnectPill } = await import("../../src/features/shared/ReconnectPill");

const pass = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));
const overSheets = () => document.querySelector("[data-over-sheets]");

test("a dropped connection is said over an open sheet after its quiet minutes, and nothing is left there once it is back", async () => {
  await openChat({ over: <ReconnectPill /> });
  expect(overSheets()).toBeNull();
  jest.useFakeTimers();
  try {
    await act(async () => sockets.at(-1)?.drop());
    await pass(119_000);
    expect(overSheets()).toBeNull();
    await pass(1_000);
    expect(overSheets()?.textContent).toContain("Reconnecting");
    await act(async () => sockets.at(-1)?.open());
    expect(overSheets()).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

test("it keeps one place, the reminder under it, and waits while a notice is open", async () => {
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
      </>
    ),
  });
  const topOf = (el: Element | null | undefined) => {
    for (let at = el; at; at = at.parentElement) {
      const { position, top } = StyleSheet.flatten(given.get(at)?.style) ?? {};
      if (position === "absolute" && typeof top === "number") return top;
    }
    throw new Error("placed nowhere");
  };
  const pill = () => document.querySelector("[role=alert]");
  const small = () => [...document.querySelectorAll<HTMLElement>("[role=button][aria-label*='Ada']")].at(-1);
  const reminder = () => topOf(small());
  jest.useFakeTimers();
  try {
    await act(async () => island.arrive(waits));
    await act(async () => island.putAway());
    const rests = reminder();
    await act(async () => sockets.at(-1)?.drop());
    await pass(120_000);
    const tall = 58;
    await act(async () => given.get(pill() as Element)?.onLayout({ nativeEvent: { layout: { height: tall } } }));
    const place = topOf(pill());
    expect(reminder()).toBe(place + tall + 8);

    await act(async () => small()?.click());
    expect(pill()).toBeNull();
    await act(async () => toPress("Close").click());
    expect(topOf(pill())).toBe(place);

    await act(async () => sockets.at(-1)?.open());
    expect(reminder()).toBe(rests);
    await act(async () => sockets.at(-1)?.drop());
    await act(async () => island.dismiss(waits.id));
    await pass(120_000);
    expect(topOf(pill())).toBe(place);
  } finally {
    jest.useRealTimers();
    await act(async () => island.dismiss(waits.id));
  }
});
