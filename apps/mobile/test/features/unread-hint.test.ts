import { describe, expect, test } from "bun:test";
import { scrollToReveal, unreadOutOfView } from "@agenteschat/client/lib/unread";
import { PAST, pastEdges, sightNow } from "../../src/features/chats/unread-hint";

describe("the words over the list's edges while an unread conversation is out of sight", () => {
  const ROW = 76;
  // The third, the sixth and the fifteenth conversations are unread.
  const rows = [2, 5, 14].map((i) => ({ top: i * ROW, bottom: (i + 1) * ROW }));
  /** A phone 800 tall, its bars at the head and at the foot over the list, `lift` more of the foot's while it is whole. */
  const sight = (y: number, lift = 0) => sightNow(y, 800, { top: 100, bottom: 100 }, lift);

  test("stand at the edge a row is wholly past, at both with one each way, at none while a part of it shows", () => {
    expect(pastEdges(rows, sight(0))).toBe(PAST.below);
    expect(pastEdges(rows, sight(3 * ROW - 1))).toBe(PAST.below);
    expect(pastEdges(rows, sight(3 * ROW))).toBe(PAST.above | PAST.below);
    expect(pastEdges(rows, sight(14 * ROW))).toBe(PAST.above);
    expect(pastEdges([{ top: 0, bottom: ROW }], sight(0))).toBe(PAST.none);
    expect(pastEdges([], sight(0))).toBe(PAST.none);
  });

  test("a row under the bar at the foot is out of sight, and in sight once the bar folds", () => {
    const last = [{ top: 580, bottom: 580 + ROW }];
    expect(pastEdges(last, sight(0, 40))).toBe(PAST.below);
    expect(pastEdges(last, sight(0))).toBe(PAST.none);
  });

  test("wherever the list is, they say what a press finds, and the press brings that row in whole", () => {
    for (let y = 0; y <= 15 * ROW; y += 7)
      for (const lift of [0, 40]) {
        const now = sight(y, lift);
        const found = unreadOutOfView(rows, now);
        expect(pastEdges(rows, now)).toBe((found.above ? PAST.above : 0) | (found.below ? PAST.below : 0));
        for (const row of [found.above, found.below]) {
          if (!row) continue;
          const there = sight(y + scrollToReveal(row, now), lift);
          expect(row.top).toBeGreaterThanOrEqual(there.top);
          expect(row.bottom).toBeLessThanOrEqual(there.bottom);
        }
      }
  });
});
