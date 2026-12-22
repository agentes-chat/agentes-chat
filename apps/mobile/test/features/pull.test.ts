import { describe, expect, test } from "bun:test";
import { endsBy, pullHolds } from "../../src/features/shared/pull";

const SILENT = new Promise<never>(() => {});

describe("a pull to refresh lets the list go", () => {
  test("as soon as what it asked for came, or failed", async () => {
    const began = performance.now();
    await endsBy(Promise.resolve("rows"), 5_000);
    await endsBy(Promise.reject(new Error("down")), 5_000);
    expect(performance.now() - began).toBeLessThan(1_000);
  });

  test("and after its while when nothing answers", async () => {
    let gone = false;
    const held = endsBy(SILENT, 40).then(() => {
      gone = true;
    });
    await Bun.sleep(5);
    expect(gone).toBe(false);
    await held;
    expect(gone).toBe(true);
  });

  test("with no network it says it was felt and goes: the reads wait for a network, not the list", () => {
    expect(pullHolds(false)).toBeLessThan(1_000);
    expect(pullHolds(true)).toBeGreaterThan(5_000);
  });
});
