import { expect, test } from "bun:test";
import type { Memory } from "@agenteschat/client";
import { ADA_ID, controls, meWithRole, press, pressAction, seedState, settle, show, words } from "../render";

const { AgentMemoriesScreen } = await import("../../src/features/memory/AgentMemoriesScreen");

const NAMES = ["Alpha", "Beta", "Gamma"];
/** Ada, who knows these three facts. */
const withMemories = () => {
  const state = seedState();
  const seed = state.memories.find((m) => m.agentId === ADA_ID) as Memory;
  state.memories = NAMES.map((text) => ({
    ...seed,
    id: text.toLowerCase(),
    text,
    summary: null,
    kind: "fact",
    archived: false,
  }));
  return state;
};
const rows = () => controls().flatMap((name) => NAMES.find((n) => name === n || name.startsWith(`${n},`)) ?? []);

test("many memories are archived at once, with Undo, and the ones that didn't change stay picked", async () => {
  const state = withMemories();
  let refuse = true;
  await show(<AgentMemoriesScreen agentId={ADA_ID} />, {
    state,
    server: (api) => {
      const { setArchived } = api.memory;
      api.memory.setArchived = async (org, id, archived) => {
        if (id === "beta" && refuse) throw new Error("no");
        return setArchived(org, id, archived);
      };
    },
  });
  await press("Select");
  await press("Alpha");
  await press("Beta");
  expect(words()).toContain("2 selected");
  await press("Archive");
  await settle();
  expect(words()).toContain("1 memory archived.");
  expect(words()).toContain("1 memory didn't change.");
  expect(rows()).toEqual(["Beta", "Gamma"]);
  expect(words()).toContain("1 selected");

  await press("Undo");
  await settle();
  expect(rows()).toEqual(NAMES);
  refuse = false;
  await press("Archive");
  await settle();
  expect(rows()).toEqual(["Alpha", "Gamma"]);

  // Archived, it is restored from its own list.
  await press("Archived");
  expect(words()).toContain("Beta");
  await pressAction("Beta", "Restore");
  await settle();
  expect(state.memories.filter((m) => m.archived)).toEqual([]);
});

test("who can't change what it knows only reads it", async () => {
  const state = withMemories();
  meWithRole(state, []);
  await show(<AgentMemoriesScreen agentId={ADA_ID} />, { state });
  expect(rows()).toEqual(NAMES);
  expect(controls()).not.toContain("Select");
});
