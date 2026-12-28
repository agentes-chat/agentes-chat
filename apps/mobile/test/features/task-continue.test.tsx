import { expect, test } from "bun:test";
import type { ApiClient, EndedTask } from "@agenteschat/client";
import { now } from "../native";
import { ADA_ID, asked, controls, ENG_ID, leavable, phone, press, pull, seedState, show, tell, words } from "../render";
import { creditStop } from "./fixtures";

const { AgentTasksScreen } = await import("../../src/features/task-manager/AgentTasksScreen");
const { TaskManagerScreen } = await import("../../src/features/task-manager/TaskManagerScreen");
const { TaskScreen } = await import("../../src/features/task-manager/TaskScreen");

const stop = (over: Partial<EndedTask> = {}) => creditStop({ agentId: ADA_ID, channelId: ENG_ID, ...over });
const EARLIER = "2026-01-05T15:00:00.000Z";

function workspace(ended: EndedTask[], stoppedEarlier?: EndedTask[]) {
  const state = seedState();
  state.taskManager = { tasks: [], ended, activity: {}, ...(stoppedEarlier ? { stoppedEarlier } : {}) };
  return state;
}
const continued = (state: ReturnType<typeof workspace>) =>
  asked(state, "working.continueTasks").map((args) => args[1] as string[]);

test("what a lack of credit stopped is on the open list, each with Continue, and all of them at once", async () => {
  const state = workspace(
    [stop(), stop({ runId: "e2", label: "Compare the plans", status: "done", stopped: null, canContinue: false })],
    [stop({ runId: "e3", label: "Send the report", finishedAt: EARLIER, startedAt: EARLIER })],
  );
  await show(<TaskManagerScreen />, { state });
  expect(controls().find((name) => name.startsWith("Send the report"))).toMatch(/Stopped, no credit, .*Jan 5/);
  // With one from before today in it, the list is no longer today's.
  expect(words()).not.toContain("Ended today");
  expect(controls().filter((name) => name === "Continue")).toHaveLength(2);
  await press("Continue all (2)");
  expect(continued(state).map((ids) => [...ids].sort())).toEqual([["e1", "e3"]]);
});

test("a single one continues alone, with no Continue all, and while it goes nothing else is pressed", async () => {
  const state = workspace([stop()]);
  let done = () => {};
  await show(<AgentTasksScreen agentId={ADA_ID} from={null} />, {
    state,
    server: (api) => {
      if (!api.working?.continueTasks) return;
      const { continueTasks } = api.working;
      api.working.continueTasks = async (...args) => {
        await new Promise<void>((resolve) => {
          done = resolve;
        });
        return continueTasks(...args);
      };
    },
  });
  expect(words()).toContain("Ended today");
  expect(controls().join()).not.toContain("Continue all");
  await press("Continue");
  expect(controls()).toContain("Continue (off)");
  done();
});

test("hundreds of them are drawn a few at a time, and all of them go on in as many calls as the server takes", async () => {
  const state = workspace(
    [],
    Array.from({ length: 230 }, (_, i) => stop({ runId: `e${i}`, label: `Task ${i}` })),
  );
  await show(<TaskManagerScreen />, { state });
  const drawn = controls().filter((name) => name.startsWith("Task ")).length;
  expect(drawn).toBeGreaterThan(5);
  expect(drawn).toBeLessThan(40);
  await press("Continue all (230)");
  expect(continued(state).map((ids) => ids.length)).toEqual([100, 100, 30]);
  expect(new Set(continued(state).flat()).size).toBe(230);
});

test("a list with nothing to continue stays folded", async () => {
  await show(<TaskManagerScreen />, {
    state: workspace([stop({ status: "done", stopped: null, canContinue: false })]),
  });
  expect(words()).toContain("Ended today");
  expect(words()).not.toContain("Check the invoices");
});

test("its own screen, from before today too, continues it and gives way to the list", async () => {
  const state = workspace([], [stop({ finishedAt: EARLIER, startedAt: EARLIER })]);
  await show(<TaskScreen runId="e1" />, { state });
  expect(words()).toContain("Stopped, no credit");
  const before = phone.back;
  await press("Continue");
  expect(continued(state)).toEqual([["e1"]]);
  expect(phone.back).toBe(before + 1);
});

/** A server that answers Continue only when told to, well or not. */
function slowly() {
  const reply = { ok: () => {}, no: () => {} };
  const server = (api: ApiClient) => {
    if (!api.working?.continueTasks) return;
    const { continueTasks } = api.working;
    api.working.continueTasks = async (...args) => {
      await new Promise<void>((resolve, reject) => {
        reply.ok = resolve;
        reply.no = () => reject(new Error("no"));
      });
      return continueTasks(...args);
    };
  };
  return { reply, server };
}

test("its screen gives way also when the list lost the task before the answer came", async () => {
  const state = workspace([stop()]);
  const { reply, server } = slowly();
  await show(<TaskScreen runId="e1" />, { state, server });
  await press("Continue");
  if (state.taskManager) state.taskManager.ended = [];
  await pull();
  expect(words()).not.toContain("Stopped, no credit");
  const before = phone.back;
  await tell(() => reply.ok());
  expect(phone.back).toBe(before + 1);
});

test("a person who went on to another screen meanwhile isn't taken back from it", async () => {
  const { reply, server } = slowly();
  await show(<TaskScreen runId="e1" />, { state: workspace([stop()]), server });
  await press("Continue");
  const before = phone.back;
  now.focused = false;
  await tell(() => reply.ok());
  expect(phone.back).toBe(before);
});

test("one refused once the person left the list says so all the same", async () => {
  const { reply, server } = slowly();
  const tasks = leavable(<TaskManagerScreen />);
  await show(tasks.place, { state: workspace([stop()]), server });
  await press("Continue");
  await tasks.go();
  await tell(() => reply.no());
  expect(words()).toContain("Something went wrong");
});

test("one the server refuses says why and stays", async () => {
  await show(<TaskManagerScreen />, {
    state: workspace([stop()]),
    server: (api) => {
      if (api.working) api.working.continueTasks = () => Promise.reject(new Error("no"));
    },
  });
  await press("Continue");
  expect(words()).toContain("Something went wrong");
  expect(controls()).toContain("Continue");
});
