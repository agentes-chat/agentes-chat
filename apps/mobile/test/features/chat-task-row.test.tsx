import { afterEach, expect, test } from "bun:test";
import {
  type ApiClient,
  ApiError,
  applyChannelEvent,
  emptyStreams,
  type Issue,
  type Message,
  type RoutineRun,
  type WorkView,
} from "@agenteschat/client";
import type { WorkMove } from "@agenteschat/client/lib/long-work";
import { QueryClient } from "@tanstack/react-query";
import { routineRun } from "../../../web/test/fakes/planning";
import { ADA_ID, ATLAS_ID, controls, ENG_ID, ORG_ID, phone, press, show, toPress, words } from "../render";
import { longWork, message } from "./fixtures";

const { IssueTakenLine } = await import("../../src/features/chat/issue-work");
const { forgetKeptSizes } = await import("../../src/features/chat/kept-sizes");
const { RowPartContext } = await import("../../src/features/chat/look");
const { upIntoView } = await import("../../src/features/chat/scroll");
const { MessageWorkLine, RoutineRunRow, WorkingRunsContext } = await import("../../src/features/chat/WorkLine");
const { messageActionsOf } = await import("../../src/features/chat/sheets");
const { default: i18n } = await import("i18next");

const update = { text: "Read the list", at: new Date().toISOString(), seq: 1 };
const asks = { state: "waiting_input" as const, question: { text: "Send them now?", messageId: "q1" } };
/** Its run as this phone hears it: a search going on, out of the conversation's own rows. */
const run = { channelId: ENG_ID, threadId: null, runId: "r1", agentId: ADA_ID };
const heard = (...tools: (string | null)[]) =>
  [
    ...tools.map((tool) => ({ type: "agent.tool", ...run, tool, toolUseId: "a" })),
    { type: "agent.idle", ...run, background: true },
  ].reduce((streams, event) => applyChannelEvent(streams, event as never), emptyStreams).aside;
const searching = heard("web_search");

afterEach(forgetKeptSizes);

/** The row in the message the work was asked in, with what its run is heard to do. */
const job = (work: Partial<WorkView>, runs: typeof searching = {}, params = {}) => {
  const row = message({ id: "m1", channelId: ENG_ID });
  const own = longWork({ agentId: ADA_ID, channelId: ENG_ID, lastUpdate: update, ...work });
  return show(
    <RowPartContext.Provider value={0}>
      <WorkingRunsContext.Provider value={runs}>
        <MessageWorkLine message={{ ...row, longWork: own }} />
      </WorkingRunsContext.Provider>
    </RowPartContext.Provider>,
    { params },
  );
};
const head = () => controls()[0] as string;

test("a job is one closed row: its name and its state, the rest a press away and gone with another", async () => {
  await job({});
  expect(controls()).toEqual(["Move the reminders, Working"]);
  expect(words()).not.toContain("Read the list");
  await press(head());
  expect(toPress(head()).getAttribute("aria-expanded")).toBe("true");
  expect(words()).toContain("Read the list");
  expect(words()).toContain("Started now");
  // Where its updates go is in the held message's menu, never here.
  expect(controls()).toEqual(["Move the reminders, Working", "Stop"]);
  await press(head());
  expect(controls()).toEqual(["Move the reminders, Working"]);
  // A row that asks is closed too.
  await job({ threadId: "t1", homeThreadId: "t1", ...asks });
  expect(controls()).toEqual(["Move the reminders, Waiting for your answer"]);
  expect(words()).not.toContain("Send them now?");
});

test("an open job says what it asks, else its step, else its last update", async () => {
  const said = async (work: Partial<WorkView>, runs?: typeof searching) => {
    forgetKeptSizes();
    await job({ issue: { id: "i5", number: 5 }, ...work }, runs);
    await press(head());
    return ["Send them now?", "Searching the web", "Searched the web", "Read the list"].filter((text) =>
      words().includes(text),
    );
  };
  expect(await said({}, searching)).toEqual(["Searching the web"]);
  // Between steps it says its last update, and the steps are a press away.
  expect(await said({}, heard("web_search", null))).toEqual(["Read the list"]);
  await press("Read the list");
  expect(words()).toContain("Searched the web");
  expect(await said({})).toEqual(["Read the list"]);
  expect(await said({ threadId: "t1", ...asks }, searching)).toEqual(["Send them now?"]);
});

test("a job has one way in: its result, what it waits on, where it works, else its task", async () => {
  const issue = { id: "i5", number: 5 };
  const opens = async (work: Partial<WorkView>, name: string, params = {}) => {
    forgetKeptSizes();
    await job({ issue, ...work }, {}, params);
    await press(head());
    const ways = controls().slice(1);
    expect(ways.filter((way) => way !== "Stop")).toEqual([name]);
    await press(name);
    return JSON.stringify(phone.opened);
  };
  const done = { status: "done", state: null, resultMessageId: "done1" } as const;
  expect(await opens(done, "See the result")).toContain("m=done1");
  expect(await opens(asks, "View question")).toContain("m=q1");
  expect(await opens({ threadId: "t1" }, "Open conversation")).toContain("thread=t1");
  expect(await opens({ threadId: "t1" }, "View task", { thread: "t1" })).toBe(`["/issues/5"]`);
});

/** A task Ada took, as a row under the message it came from. */
async function task(work: Partial<WorkView> | null, more: Partial<Issue> | "gone" = {}) {
  const number = 129;
  const talk = { channelId: "c-task", rootId: "talk", count: 1, lastAt: null, participants: [], working: false };
  const own = { channelId: "c-task", threadId: "talk", homeThreadId: "talk", issue: { id: "i5", number } };
  const server = (api: ApiClient) => {
    const { get } = api.issues;
    api.issues = {
      ...api.issues,
      get: async (...args) => {
        if (more === "gone") throw new ApiError(404, "not_found", "Issue not found");
        return {
          ...(await get(...args)),
          id: "i5",
          title: "Fix the checkout",
          status: "in_progress" as const,
          conversation: talk,
          work: null,
          backgroundWork: work && longWork({ agentId: ADA_ID, lastUpdate: update, ...own, ...work }),
          ...more,
        };
      },
    };
  };
  const taken = { issueId: "i5", number, title: "Old title", agentId: ADA_ID };
  await show(
    <IssueTakenLine
      message={message({
        id: "m1",
        channelId: ENG_ID,
        author: { type: "agent", id: ADA_ID },
        meta: { issueTaken: taken },
      })}
      gap={0}
    />,
    { server },
  );
}

test("a task's row says who has it and the work's own state, and opens on its last words and one way in", async () => {
  await task({});
  expect(controls()).toEqual(["#129 Fix the checkout, Ada, Working"]);
  await press(head());
  expect(words()).toContain("Last message · now");
  expect(words()).toContain("Read the list");
  expect(controls().slice(1)).toEqual(["Open conversation", "Stop"]);
  await press("Open conversation");
  expect(phone.opened).toEqual(["/chat/c-task?thread=talk"]);
});

test("a task that waits, ended or was stopped has no Stop, and leads to its question or its result", async () => {
  await task(asks);
  expect(controls()).toEqual(["#129 Fix the checkout, Ada, Waiting for your answer"]);
  await press(head());
  expect(words()).toContain("Send them now?");
  expect(controls().slice(1)).toEqual(["Open conversation"]);
  await press("Open conversation");
  expect(phone.opened).toEqual(["/chat/c-task?thread=talk&m=q1"]);

  forgetKeptSizes();
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const over = { state: null, startedAt: at(80), finishedAt: at(10) };
  const result = { messageId: "end", text: "The empty coupon broke the total." };
  await task({ ...over, status: "done", resultMessageId: "end", result });
  expect(head()).toBe("#129 Fix the checkout, Ada, Done");
  await press(head());
  expect(words()).toContain("The empty coupon broke the total.");
  expect(words()).toContain("Finished in 1 h 10 min");
  expect(controls().slice(1)).toEqual(["See the result"]);
  await press("See the result");
  expect(phone.opened).toEqual(["/chat/c-task?thread=talk&m=end"]);

  forgetKeptSizes();
  await task({ ...over, status: "canceled", canceledByUserId: "u-walter" });
  expect(head()).toBe("#129 Fix the checkout, Ada, Stopped");
  await press(head());
  expect(words()).toContain("Walter");
  expect(controls().slice(1)).toEqual(["Open conversation"]);
});

test("before its work starts a task's row has the task's own state, and its conversation is a press away", async () => {
  await task(null);
  expect(controls()).toEqual(["#129 Fix the checkout, Ada, In progress"]);
  await press(head());
  await press("Open conversation");
  expect(phone.opened).toEqual(["/chat/c-task?thread=talk"]);
});

test("before its run is tracked as work, a task's row says how that run stands, also after a work that failed", async () => {
  const says = async (
    state: "running" | "waiting_approval" | "waiting_input",
    before: Partial<WorkView> | null = null,
  ) => {
    await task(before, { work: { agentId: ADA_ID, runId: "r2", state, since: update.at, steps: [] } });
    return head();
  };
  expect(await says("running")).toBe("#129 Fix the checkout, Ada, Working");
  expect(await says("waiting_approval")).toBe("#129 Fix the checkout, Ada, Waiting for approval");
  expect(await says("waiting_input")).toBe("#129 Fix the checkout, Ada, Waiting for an answer");
  const failed = { status: "failed", state: null, finishedAt: update.at } as const;
  expect(await says("running", failed)).toBe("#129 Fix the checkout, Ada, Working");
});

test("a task that is gone says no state, one in line no start, and one of another agent's work that agent's name", async () => {
  await task(null, "gone");
  expect(head()).toBe("#129 Old title, Ada");
  await task({ status: "queued", state: "queued", queuePosition: 2 });
  expect(head()).toBe("#129 Fix the checkout, Ada, In line");
  await press(head());
  expect(words()).not.toContain("Started");
  forgetKeptSizes();
  await task({ agentId: ATLAS_ID });
  expect(head()).toBe("#129 Fix the checkout, Atlas, Working");
});

test("work in a conversation the reader isn't in leads to the task's own, never to one they can't open", async () => {
  const hidden = { channelId: "dm-of-others", threadId: null, homeThreadId: null };
  const done = { status: "done", state: null, finishedAt: update.at, resultMessageId: "end" } as const;
  for (const over of [{}, done]) {
    forgetKeptSizes();
    await task({ ...hidden, ...over });
    await press(head());
    await press("Open conversation");
    expect(phone.opened).toEqual(["/chat/c-task?thread=talk"]);
  }
  // Where they are in it, it opens there.
  forgetKeptSizes();
  await task({ ...hidden, channelId: ENG_ID, ...done });
  await press(head());
  await press("See the result");
  expect(phone.opened).toEqual([`/chat/${ENG_ID}?m=end`]);
});

test("a routine it started is the same row: Stop while it runs, and its result once it told what it found", async () => {
  const at = new Date(Date.now() - 180_000).toISOString();
  const run = (over: Partial<RoutineRun>) => (api: ApiClient) => {
    const { list } = api.routines;
    const recentRuns = [routineRun({ id: "run1", at, finishedAt: null, status: "running", ...over })];
    const own = { id: "rt", name: "Morning digest", agentId: ADA_ID, canManage: true, recentRuns };
    api.routines = {
      ...api.routines,
      list: async (org) => (await list(org)).slice(0, 1).map((r) => ({ ...r, ...own })),
    };
  };
  const row = <RoutineRunRow routineRef={{ routineId: "rt", runId: "run1" }} />;
  await show(row, { server: run({}) });
  expect(controls()).toEqual(["Routine “Morning digest”, Working"]);
  await press(head());
  expect(words()).toContain("Started 3 min ago");
  expect(controls().slice(1)).toEqual(["Open the routine", "Stop"]);

  forgetKeptSizes();
  const link = { channelId: ENG_ID, threadId: null, messageId: "told" };
  await show(row, { server: run({ status: "reported", finishedAt: new Date().toISOString(), link }) });
  expect(head()).toBe("Routine “Morning digest”, Done");
  await press(head());
  expect(words()).toMatch(/Finished in 3.min/);
  expect(controls().slice(1)).toEqual(["See the result"]);
  await press("See the result");
  expect(JSON.stringify(phone.opened)).toContain("m=told");
});

test("a row that opens past the foot moves the list by what is hidden, and never past the row's own top", () => {
  expect(upIntoView(100, 200, 600)).toBe(0);
  expect(upIntoView(500, 200, 600)).toBe(108);
  expect(upIntoView(300, 900, 600)).toBe(300);
});

test("whoever asked takes the work's updates to a thread and back from its message's menu", () => {
  const moves: WorkMove[] = [];
  const onMoveWork = (change: WorkMove) => moves.push(change);
  /** The menu's word for it, picked. */
  const pick = (work: Partial<WorkView>, more: Partial<Message> = {}, screen: object = {}, meId = "u-walter") => {
    const held = message({ id: "m1", channelId: ENG_ID, longWork: longWork(work), ...more });
    const action = messageActionsOf(
      { message: held, canMission: false, inThread: false, onMoveWork, ...screen } as never,
      (then) => then?.(),
      { t: i18n.t, qc: new QueryClient(), orgId: ORG_ID, meId, dir: { nameOf: () => "" } } as never,
    )
      .groups.flat()
      .find((a) => a.key === "work");
    action?.onPress?.();
    return action?.label;
  };
  const inside = { inThread: true };
  const inItsThread = { threadId: "m1", homeThreadId: "m1" };
  expect(pick({})).toBe("Post updates in a thread");
  expect(pick(inItsThread, {}, inside)).toBe("Post updates in the chat");
  expect(moves).toMatchObject([
    { runId: "r1", inThread: true },
    { runId: "r1", inThread: false },
  ]);
  // Someone else's work, where nothing can be written, a reply, and a message only some people read.
  expect(pick({}, {}, {}, "u-bia")).toBeUndefined();
  expect(pick({}, {}, { onMoveWork: undefined })).toBeUndefined();
  expect(pick({}, { threadId: "m0" }, inside)).toBeUndefined();
  expect(pick({}, { meta: { confidential: true } as never })).toBeUndefined();
  expect(moves).toHaveLength(2);
});
