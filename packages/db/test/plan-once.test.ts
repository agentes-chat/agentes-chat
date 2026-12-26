import { expect, test } from "bun:test";
import { oftenRun, planOnce } from "../src/plan-once";

test("a statement's plan is kept from its 20th run on, for so many statements and no more", () => {
  const often = oftenRun({ often: 3, most: 2 });
  expect(["a", "a", "b", "a", "a"].map(often)).toEqual([false, false, false, true, true]);
  expect([often("b"), often("b")]).toEqual([false, true]);
  // Two are kept: a third stays as it was, however often it runs.
  expect(Array.from({ length: 5 }, () => often("c"))).toEqual([false, false, false, false, false]);
  expect([often("a"), often("b")]).toEqual([true, true]);
});

test("statements seen once don't pile up, and one that comes often is still found among them", () => {
  const often = oftenRun({ often: 3, counted: 10 });
  for (let i = 0; i < 1_000; i++) often(`in list of ${i}`);
  expect([often("a"), often("a"), often("a")]).toEqual([false, false, true]);
});

test("Drizzle's own `prepare: false` gives way once a statement comes often; its other options stay", () => {
  const sent: unknown[] = [];
  const client = { unsafe: (...call: unknown[]) => sent.push(call) } as unknown as Parameters<typeof planOnce>[0];
  planOnce(client);
  for (let i = 0; i < 20; i++) client.unsafe("select 1", [], { prepare: false, simple: true } as never);
  expect(sent[18]).toEqual(["select 1", [], { prepare: false, simple: true }]);
  expect(sent[19]).toEqual(["select 1", [], { prepare: true, simple: true }]);
});
