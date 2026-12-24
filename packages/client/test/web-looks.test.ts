import { beforeEach, expect, test } from "bun:test";
import { applyChannelEvent, emptyStreams, type StreamsState, type WebLook } from "../src/index";
import { SITES_SHOWN, webSites } from "../src/lib/web-sites";

const run = { channelId: "c", threadId: null, runId: "r", agentId: "a" };
let s: StreamsState;
beforeEach(() => {
  s = applyChannelEvent(emptyStreams, { type: "agent.tool", ...run, threadId: "t", tool: "web_fetch" });
});
const web = (toolUseId: string, ...looks: [string, WebLook["state"]][]) => {
  s = applyChannelEvent(s, {
    type: "agent.web",
    ...run,
    toolUseId,
    looks: looks.map(([site, state]) => ({ site, state })),
  });
};
const shown = () => webSites(s.runs.r).sites.map((x) => `${x.name} ${x.state}`);

test("each site once, keeping its place while calls beside each other change and one of its pages fails", () => {
  web("1", ["www.a.example", "open"]);
  web("2", ["b.example", "open"], ["a.example", "open"]);
  web("1", ["www.a.example", "failed"]);
  expect(shown()).toEqual(["a.example open", "b.example open"]);
  web("2", ["b.example", "failed"], ["a.example", "done"]);
  expect(shown()).toEqual(["a.example done", "b.example failed"]);
});

test("past the most it names, the others are counted and the ones shown stay", () => {
  const all = Array.from({ length: SITES_SHOWN + 3 }, (_, i): [string, "done"] => [`s${i}.example`, "done"]);
  web("1", ...all);
  expect(webSites(s.runs.r).more).toBe(3);
  expect(shown()[0]).toBe("s0.example done");
});

test("a page told after the run ended brings nothing back", () => {
  s = applyChannelEvent(s, { type: "run.finished", ...run, status: "done" } as never);
  web("2", ["late.example", "open"]);
  expect(shown()).toEqual([]);
});
