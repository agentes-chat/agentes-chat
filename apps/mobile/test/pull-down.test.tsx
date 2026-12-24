import { describe, expect, test } from "bun:test";
import { useEffect, useState } from "react";
import type Animated from "react-native-reanimated";
import { act } from "../../../packages/ui/node_modules/@testing-library/react";
import { pans, scrolled } from "./native";
import { on, show } from "./render";

const { usePulledPage, PullDown } = await import("../src/ui/PullDown");
const { PULL_ARMS, PULL_HOLDS, rubber, unrubber } = await import("../src/ui/pull-down");
const { usePullStage } = await import("../src/ui/pull-stage");
const { heldTouch } = await import("../src/ui/held-touch");
const { useAnimatedRef, useSharedValue } = await import("react-native-reanimated");
const { Text } = await import("../src/ui/Text");

const SCREEN = 844;
/** The finger's way that has the page this far down. */
const wayTo = (down: number) => unrubber(down, SCREEN);

describe("the page under a finger that pulls it", () => {
  test("goes down less and less, and one caught on its way back goes on from where it is", () => {
    const at = [0, 40, 80, 160, 320, 640].map((way) => rubber(way, SCREEN));
    expect(at[0]).toBe(0);
    at.slice(1).reduce((before, now, i) => {
      const share = (now - before) / (i === 0 ? 40 : 40 * 2 ** (i - 1));
      expect(share).toBeGreaterThan(0);
      expect(share).toBeLessThan(0.6);
      return now;
    }, 0);
    for (const down of [1, 30, PULL_HOLDS, 300]) expect(rubber(wayTo(down), SCREEN)).toBeCloseTo(down, 5);
  });
});

/** The list on screen, and what is asked of it. */
async function pulled({ loading = false } = {}) {
  const got = { asked: 0, down: () => 0, held: () => false, armed: () => false };
  function List({ busy }: { busy: boolean }) {
    const page = usePulledPage();
    const list = useAnimatedRef<Animated.ScrollView>();
    const y = useSharedValue(0);
    got.down = () => page.down.get();
    got.held = () => page.held.get();
    got.armed = () => page.armed.get();
    return (
      <PullDown
        page={page}
        list={list}
        y={y}
        loading={busy}
        onRefresh={() => {
          got.asked++;
        }}
        onBegan={() => {}}
        onEnded={() => {}}
      >
        <Text>The list</Text>
      </PullDown>
    );
  }
  await show(<List busy={loading} />);
  const pan = pans.get(on().getByText("The list").closest("[data-gesture]") as Element)?.[0];
  const event = (translationY: number, more = {}) => ({ translationY, absoluteX: 200, velocityY: 0, ...more });
  const finger = {
    down: () => act(async () => pan?.onBegin(event(0))),
    from: (at = 7) => act(async () => pan?.onActivate(event(at))),
    to: (at: number) => act(async () => pan?.onUpdate(event(at))),
    up: (at: number, more = {}) => act(async () => pan?.onDeactivate(event(at, more))),
  };
  return { got, finger };
}

describe("Android's list pulled down with the finger", () => {
  test("let go past the mark, it asks for the news once and waits down for them", async () => {
    const { got, finger } = await pulled();
    await finger.down();
    await finger.from();
    await finger.to(7 + wayTo(PULL_ARMS - 10));
    expect(got.armed()).toBe(false);
    await finger.to(7 + wayTo(PULL_ARMS + 10));
    expect([got.armed(), got.held(), got.asked]).toEqual([true, true, 0]);
    await finger.up(7 + wayTo(PULL_ARMS + 10));
    expect([got.asked, got.down(), got.held()]).toEqual([1, PULL_HOLDS, false]);
  });

  test("let go before it, or back over it, nothing is asked and the page goes back", async () => {
    const { got, finger } = await pulled();
    await finger.down();
    await finger.from();
    await finger.to(7 + wayTo(PULL_ARMS + 30));
    await finger.to(7 + wayTo(PULL_ARMS - 20));
    await finger.up(7 + wayTo(PULL_ARMS - 20));
    expect([got.asked, got.down(), got.armed()]).toEqual([0, 0, false]);
  });

  test("a call taken by the system in the middle of it asks for nothing", async () => {
    const { got, finger } = await pulled();
    await finger.down();
    await finger.from();
    await finger.to(7 + wayTo(PULL_ARMS + 30));
    await finger.up(7 + wayTo(PULL_ARMS + 30), { canceled: true });
    expect([got.asked, got.down()]).toEqual([0, 0]);
  });

  test("a finger that goes back past where it began scrolls the list", async () => {
    const { got, finger } = await pulled();
    await finger.down();
    await finger.from();
    await finger.to(60);
    expect(got.down()).toBeGreaterThan(0);
    await finger.to(-43);
    expect(got.down()).toBe(0);
    expect(scrolled.at(-1)?.y).toBe(50);
  });

  test("pulled again while it loads, it asks for nothing more and goes back to where it waits", async () => {
    const { got, finger } = await pulled({ loading: true });
    await finger.down();
    await finger.from();
    await finger.to(7 + wayTo(PULL_ARMS + 60));
    await finger.up(7 + wayTo(PULL_ARMS + 60));
    expect([got.asked, got.down()]).toEqual([0, PULL_HOLDS]);
  });

  test("a finger that held a row, whose menu is over the screen, pulls nothing", async () => {
    const { got, finger } = await pulled();
    await finger.down();
    heldTouch.set(true);
    await finger.from();
    await finger.to(300);
    await finger.up(300);
    expect([got.asked, got.down(), got.held()]).toEqual([0, 0, false]);
  });
});

test("news that come at once still have the art away for a while, then back, and only then at rest", async () => {
  const seen: string[] = [];
  let reload: (now: boolean) => void = () => {};
  function Art() {
    const [refreshing, set] = useState(false);
    reload = set;
    const stage = usePullStage(refreshing, true);
    useEffect(() => void seen.push(stage), [stage]);
    return null;
  }
  await show(<Art />);
  const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
  await act(async () => reload(true));
  await act(async () => reload(false));
  await wait(300);
  expect(seen).toEqual(["rest", "away"]);
  await wait(600);
  expect(seen).toEqual(["rest", "away", "back"]);
  await wait(600);
  expect(seen).toEqual(["rest", "away", "back", "rest"]);
});
