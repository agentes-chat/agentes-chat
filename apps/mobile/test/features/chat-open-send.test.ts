import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openingDockHeight, rememberDockHeight } from "../../src/features/chat/dock-height";
import { placingEnd, REACH_LAST, REACH_SETTLED, reachOf } from "../../src/features/chat/screen/reach";
import { followAtEnd, listRevealMs, scrollMotion, whenAtEnd } from "../../src/features/chat/scroll";
import { chatScreenSource } from "./chat-screen-source";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");
const chat = chatScreenSource();

test("a conversation opens with the dock's room known before the list places its end", () => {
  // The height laid out last, or a one-line composer over the home indicator before any.
  expect(openingDockHeight(89)).toBe(89);
  rememberDockHeight(0);
  expect(openingDockHeight(89)).toBe(89);
  rememberDockHeight(121);
  expect(openingDockHeight(89)).toBe(121);
  // A request over the field is this conversation's own: the next one opens with the room of a dock that has none.
  rememberDockHeight(286, 1, "asked");
  expect(openingDockHeight(89)).toBe(121);
  expect(openingDockHeight(89, false, "other")).toBe(121);
  // Opened again it has that room from the start, and once nothing waits in it the room of any other.
  expect(openingDockHeight(89, false, "asked")).toBe(286);
  rememberDockHeight(121, 0, "asked");
  expect(openingDockHeight(89, false, "asked")).toBe(121);
  // Peeked at from the list there is no composer to leave room for, whatever was laid out last.
  expect(openingDockHeight(89, true)).toBe(0);
  // The list's end starts there too, and the list is told as it mounts (the keyboard list's own report is a round trip
  // from the UI thread that landed after the list said it was placed: Legend List #586).
  expect(src("features/chat/list-end.ts")).toContain("const end = useSharedValue(() => box.get());");
  expect(chat).toContain("ref={attachList}");
});

/** A list as it opens: how far from its end it says it is at each look, and what was asked of it meanwhile. */
function opening(gaps: (number | undefined)[]) {
  const said: string[] = [];
  const frames: (() => void)[] = [];
  let look = 0;
  whenAtEnd(
    {
      gap: () => gaps[Math.min(look++, gaps.length - 1)],
      go: () => said.push("to its end"),
      there: () => said.push("shows"),
    },
    (run) => frames.push(run),
  );
  let waited = 0;
  while (frames.length && waited < 100) {
    waited++;
    frames.shift()?.();
  }
  return { said, waited };
}

test("opening at its latest message, the list shows only once it sits at its end", () => {
  // Already at its end as it says it is placed (nearly every opening): it shows at once.
  expect(opening([0])).toEqual({ said: ["shows"], waited: 0 });
  expect(opening([-0.4])).toEqual({ said: ["shows"], waited: 0 });
  // The list says it is placed a frame before iOS's last adjustment (Legend List #600): taken there, it shows a frame on.
  expect(opening([16, 0])).toEqual({ said: ["to its end", "shows"], waited: 1 });
  // Android stops it short of a room under the last message that hasn't reached it yet: taken there again.
  expect(opening([165, 165, 165, 165, 0])).toEqual({ said: ["to its end", "to its end", "shows"], waited: 4 });
  // One that never gets there shows where it is, soon.
  const never = opening([40]);
  expect(never.said.at(-1)).toBe("shows");
  expect(never.waited).toBeLessThanOrEqual(12);
  // A list that is gone holds nothing back.
  expect(opening([undefined])).toEqual({ said: ["shows"], waited: 0 });
  // Once: the fallback timer and the list's own word don't place it twice.
  expect(chat).toMatch(/if \(revealing\.current\) return;\s*revealing\.current = true;/);
  expect(chat).toContain("opensAtEnd.current = openFrom === null && !focusId;");
});

test("placed messages are fully visible during a push and with reduced motion", () => {
  expect(listRevealMs(scrollMotion(false), true)).toBe(0);
  expect(listRevealMs(scrollMotion(false), false)).toBe(80);
  expect(listRevealMs(scrollMotion(true), true)).toBe(0);
  expect(listRevealMs(scrollMotion(true), false)).toBe(0);
});

test("sending and following the end share the motion setting and never pull a reader out of history", () => {
  for (const reduced of [false, true]) {
    const movement = scrollMotion(reduced);
    expect(movement.animated).toBe(!reduced);
    expect(scrollMotion(reduced)).toBe(movement);
    expect(followAtEnd(movement, false, false)).toBe(movement);
    expect(followAtEnd(movement, true, false)).toBe(false);
    expect(followAtEnd(movement, false, true)).toBe(false);
    expect(followAtEnd(movement, true, true)).toBe(false);
  }
});

test("measuring the opening page keeps the tail still without interrupting sends or following an unread line", () => {
  const movement = scrollMotion(false);
  for (const step of [0, REACH_LAST - 1, REACH_LAST]) {
    const measuring = placingEnd(step, "last", "last", 0);
    expect(measuring).toBe(true);
    expect(followAtEnd(movement, false, false, measuring)).toBe(scrollMotion(true));
    expect(followAtEnd(movement, true, false, measuring)).toBe(false);
    expect(followAtEnd(movement, false, true, measuring)).toBe(false);
    expect(placingEnd(step, undefined, undefined, 0)).toBe(false);
    expect(placingEnd(step, undefined, "last", 0)).toBe(false);
    expect(placingEnd(step, "last", "next", 0)).toBe(false);
    expect(placingEnd(step, "last", "last", 1)).toBe(false);
  }
  const placed = placingEnd(REACH_SETTLED, "last", "last", 0);
  expect(placed).toBe(false);
  expect(followAtEnd(movement, false, false, placed)).toBe(movement);
  expect(followAtEnd(scrollMotion(true), false, false, placed)).toBe(scrollMotion(true));
});

test("the last expansion measures another screen before restoring animated follow", () => {
  const following = (step: number) =>
    followAtEnd(scrollMotion(false), false, false, placingEnd(step, "last", "last", 0));
  expect(reachOf(REACH_LAST - 1, 874)).toBe(437);
  expect(reachOf(REACH_LAST, 874)).toBe(874);
  expect(following(REACH_LAST)).toBe(scrollMotion(true));
  expect(reachOf(REACH_SETTLED, 874)).toBe(874);
  expect(following(REACH_SETTLED)).toBe(scrollMotion(false));
});

test("a message sent slides up into view in one motion and is there at once, whole", () => {
  // The field going back to one line goes in with that motion (`dock-follow.test.ts`). Meanwhile the keyboard list's own
  // shift is held, and a cover keeps its own hold.
  expect(chat).toMatch(
    /if \(glide === 0\) return;\s*if \(!covered\.current\) freeze\.value = true;\s*const timer = setTimeout\(\(\) => \{\s*setGlide\(0\);\s*if \(!covered\.current\) freeze\.value = false;\s*\}, GLIDE_MS\);/,
  );
  // My own words never fade in; someone else's still rise in, but in a file's sheet, which stays still over the file.
  expect(chat).toContain("const [risesIn] = useState(() => fresh && m.author.id !== meId);");
  expect(chat).toContain("<Animated.View entering={ENTER} style={litStyle}>");
  // The rows a scroll mounts (not fresh) are plain views, the same kind for the row's whole life.
  expect(chat).toContain("<View style={litStyle}>{parts}</View>");
});
