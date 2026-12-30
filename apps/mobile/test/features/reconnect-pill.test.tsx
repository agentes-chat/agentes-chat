import { expect, jest, test } from "bun:test";
import { act } from "react";
import { notification } from "../../../web/test/fakes/notifications";
import { openChat, sockets } from "../chat";
import { ADA_ID } from "../render";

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

test("it stands under the reminder that rests below the header", async () => {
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
  jest.useFakeTimers();
  try {
    await act(async () => sockets.at(-1)?.drop());
    await pass(120_000);
    const pill = () => topOf(document.querySelector("[role=alert]"));
    const alone = pill();
    await act(async () => island.arrive(waits));
    await act(async () => island.putAway());
    const reminder = topOf(document.querySelector("[role=button][aria-label*='Ada']"));
    expect(pill()).toBeGreaterThan(alone);
    expect(pill()).toBeGreaterThanOrEqual(reminder + 44);
  } finally {
    jest.useRealTimers();
    await act(async () => island.dismiss(waits.id));
  }
});
