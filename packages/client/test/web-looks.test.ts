import { expect, test } from "bun:test";
import { applyChannelEvent, emptyStreams } from "../src/index";

const run = { channelId: "c", threadId: null, runId: "r", agentId: "a" };

test("what an agent looks at on the web keeps its order while calls beside each other change, and ends with the run", () => {
  let s = applyChannelEvent(emptyStreams, { type: "agent.tool", ...run, threadId: "t", tool: "web_search" });
  const web = (toolUseId: string, looks: object[]) => {
    s = applyChannelEvent(s, { type: "agent.web", ...run, toolUseId, looks: looks as never });
  };
  web("1", [{ query: "bairros", state: "open" }]);
  web("2", [
    { site: "a.example.com", state: "open" },
    { site: "b.example.com", state: "open" },
  ]);
  web("1", [{ query: "bairros", state: "done", found: ["a.example.com"] }]);
  web("2", [
    { site: "a.example.com", state: "failed" },
    { site: "b.example.com", state: "open" },
  ]);
  expect(s.runs.r?.web?.map((l) => ["query" in l ? l.query : l.site, l.state])).toEqual([
    ["bairros", "done"],
    ["a.example.com", "failed"],
    ["b.example.com", "open"],
  ]);
  s = applyChannelEvent(s, { type: "run.finished", ...run, status: "done" } as never);
  web("2", [{ site: "late.example.com", state: "open" }]);
  expect(s.runs.r?.web ?? []).toEqual([]);
});
