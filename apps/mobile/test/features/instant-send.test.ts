import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { outgoingTimePlacement } from "../../src/features/chat/logic";

const row = readFileSync(join(import.meta.dir, "../../src/features/chat/MessageRow.tsx"), "utf8");

describe("a message I send reads as sent at once", () => {
  test("its words are in ink while it goes, never greyed until the server answers", () => {
    expect(row).not.toContain('muted={m.local === "pending"');
    expect(row).toContain("muted={workOver}");
  });

  test("its time is there from the start, under my rows or behind the pull in bubbles, so nothing moves when the server's copy lands", () => {
    for (const run of ["solo", "start", "mid", "end"] as const) {
      for (const local of ["pending", undefined] as const) {
        expect(outgoingTimePlacement(local, run, true)).toBe("swipe");
        expect(outgoingTimePlacement(local, run, false)).toBe(run === "solo" || run === "end" ? "footer" : null);
      }
      expect(outgoingTimePlacement("failed", run, true)).toBeNull();
      expect(outgoingTimePlacement("failed", run, false)).toBeNull();
    }
  });

  test("a deleted row shows its original sent time", () => {
    expect(row).toContain("createdAt={props.message.createdAt}");
    expect(row.match(/function DeletedRow[\s\S]+?interface RowProps/)?.[0]).toContain("when.time(createdAt)");
  });

  test('"Sending" only when the server is really slow; offline it still says when it will go', () => {
    expect(row).toContain("const SLOW_SEND_MS = 2000;");
    expect(row).toContain("const timer = setTimeout(() => setSlow(true), SLOW_SEND_MS);");
    expect(row).toContain("if (!offline && !slow) return null;");
  });
});
