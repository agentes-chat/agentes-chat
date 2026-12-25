import { describe, expect, test } from "bun:test";
import { ApiError } from "@agenteschat/client";
import { seedDm } from "../../../web/test/fake-api";
import { fakeVoiceCalls } from "../../../web/test/fakes/calls";
import {
  ADA_ID,
  ATLAS_ID,
  asked,
  controls,
  type FakeState,
  meWithRole,
  ORG_ID,
  phone,
  press,
  pressable,
  seedState,
  show,
} from "../render";

const { AgentProfileScreen } = await import("../../src/features/agents/AgentProfileScreen");
const { RoutineForm } = await import("../../src/features/routines/RoutineForm");

const page = <AgentProfileScreen id={ADA_ID} />;
const ada = (state: FakeState) => state.agents.find((a) => a.id === ADA_ID) as FakeState["agents"][number];
/** What stands under its name to start something with it, in order. */
const doors = () => controls().filter((name) => ["Chat", "Call", "Task", "Routine"].includes(name));

describe("what one starts with an agent from its page", () => {
  test("a conversation, a call, a task and a routine, each opened for that agent", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls({});
    const dm = seedDm(state, { type: "agent", id: ADA_ID });
    // The phone's own calls (`phoneCallsShape`).
    await show(page, { state, server: (api) => void Object.assign(api.calls, { addAgent: () => {} }) });
    expect(doors()).toEqual(["Chat", "Call", "Task", "Routine"]);
    await press("Chat");
    await press("Task");
    await press("Routine");
    expect(phone.opened).toEqual([
      `/chat/${dm}`,
      { pathname: "/issues/new", params: { agent: ADA_ID } },
      { pathname: "/routines/new", params: { agent: ADA_ID } },
    ]);
    await press("Call");
    expect(asked(state, "calls.start").map(([channel]) => channel)).toEqual([dm]);
    // One we already talk in is never asked for.
    expect(asked(state, "dms.open")).toEqual([]);
  });

  test("the first time, the conversation is opened by the server, once, and one it refuses is said", async () => {
    const state = seedState();
    await show(page, { state });
    await press("Chat");
    expect(asked(state, "dms.open")).toEqual([[ORG_ID, { agentId: ADA_ID }]]);
    expect(phone.opened).toEqual([expect.stringMatching(/^\/chat\//)]);
    await show(page, {
      state: seedState(),
      server: (api) => {
        api.dms.open = async () => {
          throw new ApiError(403, "forbidden", "No");
        };
      },
    });
    await press("Chat");
    expect(phone.opened).toEqual([]);
    expect(pressable("Chat")).not.toBeNull();
  });

  test("one that doesn't answer me has none of them: the page says so, with who to ask", async () => {
    const state = seedState();
    meWithRole(state, ["post", "dm_agents"]);
    Object.assign(ada(state), { ownerUserId: "u-joao", audience: { mode: "people", userIds: ["u-rita"] } });
    await show(page, { state });
    expect(doors()).toEqual([]);
    expect(pressable("Ask for access")).not.toBeNull();
  });
});

test("a routine asked on an agent's page is that agent's from the start; one asked elsewhere, the first agent's", async () => {
  await show(<RoutineForm editId={null} forAgent={ATLAS_ID} />, { state: seedState() });
  expect(controls()).toContain("Who does it, Atlas");
  await show(<RoutineForm editId={null} />, { state: seedState() });
  expect(controls()).toContain("Who does it, Ada");
});
