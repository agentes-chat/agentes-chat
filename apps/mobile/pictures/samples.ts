import type { ApiClient, ManagedTask, TaskManagerView } from "@agenteschat/client";
import { ADA_ID, ATLAS_ID, ENG_ID, type FakeState, NOW } from "../../web/test/fake-api";

/**
 * States of the made-up workspace a picture is taken of, one at a time: a manual launch names the one it opens with
 * (`-sample agents-paused`). `state` goes in before the server is made, `server` changes what that one answers.
 */
interface Sample {
  state?: (state: FakeState) => void;
  server?: (api: ApiClient) => void;
}

const ago = (minutes: number) => new Date(Math.max(NOW.getTime(), Date.now()) - minutes * 60_000).toISOString();

const task = (over: Partial<ManagedTask>): ManagedTask => ({
  runId: "r1",
  agentId: ADA_ID,
  channelId: ENG_ID,
  channelKind: "channel",
  channelName: "eng",
  threadId: null,
  status: "running",
  startedAt: ago(6),
  createdAt: ago(6),
  label: "Check the login fix on the phone",
  background: false,
  routine: null,
  plan: null,
  requester: { userId: "u-walter", name: "Walter" },
  brain: "model",
  machine: null,
  now: null,
  steps: 4,
  pendingMessageIds: [],
  canStop: true,
  ...over,
});

const manager = (view: Partial<TaskManagerView>): TaskManagerView => ({
  tasks: [],
  ended: [],
  activity: {},
  paused: null,
  ...view,
});

const PAUSED_WAIT: NonNullable<ManagedTask["wait"]> = {
  code: "agents_paused",
  key: null,
  plan: null,
  model: null,
  scope: null,
  percent: null,
  window: null,
  resetsAt: null,
  canContinue: false,
};
const held = { status: "waiting_input", held: "computer_busy", work: null, wait: PAUSED_WAIT } as const;

export const SAMPLES: Record<string, Sample> = {
  /** `/task-manager`: work going on, the pause in the bar's "…". */
  "agents-working": {
    state: (state) => {
      state.taskManager = manager({
        tasks: [task({}), task({ runId: "r2", agentId: ATLAS_ID, label: "Compare the two deploy workflows" })],
      });
    },
  },
  /** `/task-manager`, `/task-manager/r1`: every agent paused, two tasks held. An approved request of a paused run waits
   * in line: `/approval/ap-deploy` and Activity's requests. */
  "agents-paused": {
    state: (state) => {
      state.taskManager = manager({
        paused: { at: ago(12), by: { userId: "u-joao", name: "João Pedro de Albuquerque Vasconcelos" } },
        tasks: [
          task(held),
          task({ ...held, runId: "r2", agentId: ATLAS_ID, label: "Compare the two deploy workflows" }),
        ],
      });
      state.approvals = state.approvals.map((a) =>
        a.id === "ap-deploy"
          ? { ...a, status: "approved", decidedByUserId: "u-walter", decidedAt: ago(5), agentsPaused: true }
          : a,
      );
    },
  },
};
