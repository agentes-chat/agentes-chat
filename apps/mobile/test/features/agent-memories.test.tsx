import { expect, test } from "bun:test";
import type { Memory } from "@agenteschat/client";
import { ADA_ID, controls, meWithRole, phone, press, seedState, settle, show, words } from "../render";

const { MemoryPage } = await import("../../src/features/memory/MemoryPage");
const { MemoryScreen } = await import("../../src/features/memory/MemoryScreen");
const { SheetHostProvider } = await import("../../src/features/shared/SheetHost");
const { MemoryView } = await import("../../src/features/agents/views/MemoryView");

const NAMES = ["Alpha", "Beta", "Gamma"];
/** Ada, who knows these three facts. */
const withMemories = (more: Partial<Memory>[] = []) => {
  const state = seedState();
  const seed = state.memories.find((m) => m.agentId === ADA_ID) as Memory;
  const fact = (text: string): Memory => ({
    ...seed,
    id: text.toLowerCase(),
    text,
    summary: null,
    kind: "fact",
    archived: false,
  });
  state.memories = [...NAMES.map(fact), ...more.map((over) => ({ ...fact(over.text ?? ""), ...over }))];
  return state;
};
const rows = () => controls().flatMap((name) => NAMES.find((n) => name === n || name.startsWith(`${n},`)) ?? []);

test("many memories are archived at once, with Undo, and the ones that didn't change stay picked", async () => {
  const state = withMemories();
  let refuse = true;
  await show(<MemoryScreen agent={ADA_ID} />, {
    state,
    server: (api) => {
      const { setArchived } = api.memory;
      api.memory.setArchived = async (org, id, archived) => {
        if (id === "beta" && refuse) throw new Error("no");
        return setArchived(org, id, archived);
      };
    },
  });
  await press("More options");
  expect(controls()).not.toContain("Archived");
  await press("Select");
  await press(/^Alpha/);
  await press(/^Beta/);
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

  // From the archived ones, all of them come back, and the page is the agent's memory again.
  await press("More options");
  await press("Archived");
  expect(rows()).toEqual(["Beta"]);
  await press("More options");
  await press("Select");
  await press(/^Beta/);
  await press("Restore");
  await settle();
  expect(state.memories.filter((m) => m.archived)).toEqual([]);
  expect(rows().toSorted()).toEqual(NAMES);
});

test("all of them are picked at once, but for a rule that isn't mine to take back", async () => {
  const state = withMemories([
    { id: "mine", text: "Answer in English", kind: "rule", removable: true },
    { id: "theirs", text: "Never on Fridays", kind: "rule", removable: false },
  ]);
  await show(<MemoryScreen agent={ADA_ID} />, { state });
  await press("More options");
  await press("Select");
  await press("Select all 4");
  await press("Archive");
  await settle();
  expect(state.memories.filter((m) => !m.archived).map((m) => m.id)).toEqual(["theirs"]);
});

test("an archived memory opens and is restored from its own page", async () => {
  const state = withMemories([{ id: "old", text: "Ships on Mondays", archived: true }]);
  await show(<MemoryScreen agent={ADA_ID} />, { state });
  expect(words()).not.toContain("Ships on Mondays");
  await press("More options");
  await press("Archived");
  await press(/^Ships on Mondays/);
  expect(phone.opened).toEqual([`/memory/old?agent=${ADA_ID}`]);

  await show(<MemoryPage id="old" agent={ADA_ID} />, { state });
  expect(controls()).not.toContain("Correct it");
  await press("Restore");
  await settle();
  expect(state.memories.find((m) => m.id === "old")?.archived).toBe(false);
});

test("who can't change what it knows only reads it", async () => {
  const state = withMemories();
  meWithRole(state, []);
  for (const agent of state.agents) agent.ownerUserId = "u-joao";
  await show(<MemoryScreen agent={ADA_ID} />, { state });
  expect(rows()).toEqual(NAMES);
  await press("More options");
  expect(controls()).not.toContain("Select");
});

test("an agent's own page leads to all it knows", async () => {
  await show(
    <SheetHostProvider>
      <MemoryView id={ADA_ID} />
    </SheetHostProvider>,
    { state: withMemories() },
  );
  await press("What Ada knows");
  expect(phone.opened).toEqual([`/memory?agent=${ADA_ID}`]);
});

test("an agent's own list that didn't load says so, over what is known of them", async () => {
  let refuse = true;
  const state = withMemories([{ id: "old", text: "Ships on Mondays", archived: true }]);
  await show(<MemoryScreen agent={ADA_ID} />, {
    state,
    server: (api) => {
      const { list } = api.memory;
      api.memory.list = async (...args) => {
        if (refuse) throw new Error("no");
        return list(...args);
      };
    },
  });
  expect(rows()).toEqual(NAMES);
  refuse = false;
  await press(/^Couldn.t load this/);
  await settle();
  await press("More options");
  expect(controls().some((name) => name.startsWith("Archived"))).toBe(true);
});
