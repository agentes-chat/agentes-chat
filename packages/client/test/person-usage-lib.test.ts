import { expect, test } from "bun:test";
import { monthPart, personShare } from "../src/lib/person-usage";

const limit = (limitUsd: number | null) => ({
  percent: null,
  state: "none" as const,
  requested: false,
  reachedAt: null,
  limitUsd,
});

test("who used a plan reads as part of their limit, else of everyone's use", () => {
  expect(personShare({ percent: 80, costUsd: 8 }, 40)).toEqual({ of: "limit", percent: 80 });
  expect(personShare({ percent: null, costUsd: 8 }, 40)).toEqual({ of: "total", percent: 20 });
  // Nobody used anything.
  expect(personShare({ percent: null, costUsd: 0 }, 0)).toEqual({ of: "total", percent: 0 });
});

test("a month's amounts: dollars when the keys paid it all, a part of the limit or of the month once a plan did", () => {
  const month = { money: true, estimated: false, limit: limit(50), total: 20 };
  expect(monthPart("en", month, 5)).toBe("$5.00");
  expect(monthPart("en", { ...month, estimated: true }, 5)).toBe("10%");
  expect(monthPart("en", { ...month, estimated: true, limit: limit(null) }, 5)).toBe("25%");
  expect(monthPart("en", { ...month, estimated: true, limit: limit(null), total: 0 }, 0)).toBe("0%");
  // Without money the server already sends the percent.
  expect(monthPart("en", { ...month, money: false, estimated: true }, 5)).toBe("5%");
});
