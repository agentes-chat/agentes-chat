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

test("a range on a value of the call's is planned for that value each time; one between columns, or a JSON path, isn't one", () => {
  const kept = (text: string) => oftenRun({ often: 1 })(text);
  for (const range of ['"created_at" > $3', '"created_at" <= $3', "m.created_at < ($2::timestamptz)", "seq >=$1"])
    expect([range, kept(`select 1 where ${range}`)]).toEqual([range, false]);
  for (const other of [
    '"id" = $1',
    '"id" in ($1, $2)',
    "m.created_at > r.read_at",
    "meta->>$1 = $2",
    "meta -> $1",
    "kind <> $1",
  ])
    expect([other, kept(`select 1 where ${other}`)]).toEqual([other, true]);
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
  expect(sent[19]).toEqual(["select 1", [], { prepare: true, simple: true, onexecute: expect.any(Function) }]);
});

test("a named statement has its connection to itself, and a transaction's begin keeps its own say", () => {
  const sent: { prepare?: boolean; onexecute?: () => unknown }[] = [];
  const client = { unsafe: (_text: string, _args: unknown, options: object) => sent.push(options) };
  planOnce(client as unknown as Parameters<typeof planOnce>[0]);
  const { unsafe } = client as unknown as { unsafe: (text: string, args: unknown[], options: object) => void };
  unsafe("select 1", [], { prepare: true });
  expect(sent[0]?.onexecute?.()).toBe(false);
  unsafe("select 1", [], {});
  expect(sent[1]).toEqual({ prepare: false });
  const reserves = () => "reserved";
  for (let i = 0; i < 20; i++) unsafe("begin ", [], { onexecute: reserves });
  expect(sent.at(-1)).toEqual({ prepare: true, onexecute: reserves });
});
