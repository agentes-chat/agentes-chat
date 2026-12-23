import { expect, test } from "bun:test";
import type { AiAccounts, ApiClient } from "@agenteschat/client";
import { fakeMachinesOf, LODI_ID, withRightHand } from "../../../web/test/fake-api";
import {
  ADA_ID,
  ATLAS_ID,
  asked,
  controls,
  type FakeState,
  ORG_ID,
  phone,
  press,
  seedState,
  show,
  words,
} from "../render";

const { WhoUsesScreen } = await import("../../src/features/ai/WhoUses");
const { UsageScreen } = await import("../../src/features/usage/UsageScreen");

type Account = AiAccounts["accounts"][number];
const account = (id: string, label: string, usedBy: string[]): Account => ({
  id,
  kind: "claude_code",
  label,
  named: true,
  email: `${id}@example.com`,
  plan: "max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  shared: true,
  usedBy,
  usage: null,
  provider: null,
  keyHint: null,
  machineId: "machine_1",
  computer: "MacBook",
});

/** Ada, Atlas and Lodi, all mine: Ada on Work, the others on nothing of these. Spare has nobody. */
function team(): { state: FakeState; server: (api: ApiClient) => void } {
  const state = withRightHand(seedState());
  for (const a of state.agents) a.ownerUserId = "u-walter";
  return {
    state,
    server: (api) => {
      const fake = fakeMachinesOf.get(api);
      fake?.pair({ id: "machine_1", name: "MacBook" });
      fake?.setAiAccounts({
        accounts: [account("work", "Work", ["Ada"]), account("spare", "Spare", [])],
        computers: [],
      });
    },
  };
}

/** The changes asked for, without the previews of what each would do. */
const setups = (state: FakeState) =>
  asked(state, "agents.applySetup")
    .map(([, input]) => input as Parameters<ApiClient["agents"]["applySetup"]>[1])
    .filter((input) => !input.preview);

test("Select all puts everyone on the account at once, and one Undo puts them all back", async () => {
  const { state, server } = team();
  await show(<WhoUsesScreen source={{ account: "spare" }} start="none" added={null} />, { state, server });
  expect(controls()).toContain("Save (off)");
  await press("Select all");
  await press("Use on 3 agents");
  // Each keeps how it thinks; the right hand's is the person's own choice for it.
  expect(setups(state)).toEqual([
    {
      agentIds: [ADA_ID, ATLAS_ID],
      setup: expect.objectContaining({ brain: "claude_code", account: "spare", accountOnly: true }),
    },
  ]);
  expect(asked(state, "agents.setBrain")).toEqual([
    [ORG_ID, LODI_ID, { scope: "mine", brain: "claude_code", account: "spare" }],
  ]);
  expect(words()).toContain("3 agents now think with Spare.");
  expect(phone.back).toBe(1);
  await press("Undo");
  expect(setups(state).at(-1)).toMatchObject({ agentIds: [ADA_ID, ATLAS_ID], setup: { brain: "model" } });
  expect(asked(state, "agents.setBrain").at(-1)).toEqual([ORG_ID, LODI_ID, { scope: "mine", brain: "model" }]);
});

test("as the end of adding an AI, whom it was for starts checked, and the message that asked for it is answered", async () => {
  const { state, server } = team();
  await show(<WhoUsesScreen source={{ account: "spare" }} start={[ATLAS_ID]} added={{ from: "m1" }} />, {
    state,
    server,
  });
  expect(controls()).toContain("Select all, 1 of 3");
  await press("Use on 1 agent");
  expect(setups(state).map((s) => s.agentIds)).toEqual([[ATLAS_ID]]);
  expect(asked(state, "chat.answerNow")).toEqual([[ORG_ID, "m1"]]);
});

test("on Agents, Select all then one button change the AI of everyone but the right hand", async () => {
  await show(<UsageScreen opens="agents" />, team());
  await press("Select all");
  expect(controls()).toContain("Select all, 2 of 2");
  await press("Change AI for 2 agents");
  expect(phone.opened).toEqual([`/agents-ai?ids=${encodeURIComponent([ADA_ID, ATLAS_ID].join(","))}`]);
  // Back here, the rows open each one's own again.
  await press(/^Atlas/);
  expect(phone.opened.at(-1)).toBe(`/agent-ai/${ATLAS_ID}`);
});
