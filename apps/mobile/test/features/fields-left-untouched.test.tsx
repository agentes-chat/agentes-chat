import { expect, test } from "bun:test";
import { keys } from "@agenteschat/client";
import { act, fireEvent } from "../../../../packages/ui/node_modules/@testing-library/react";
import { LODI_ID, withRightHand } from "../../../web/test/fake-api";
import { asked, field, ORG_ID, seedState, settle, show, type } from "../render";

const { GeneralScreen } = await import("../../src/features/settings/GeneralScreen");
const { RightHandSettingsScreen } = await import("../../src/features/right-hand/SettingsScreen");

/*
 * A field that saves as it is left, changed elsewhere since the screen was drawn: leaving it never puts the old value back.
 */

const leave = async (name: string) => {
  await act(async () => {
    fireEvent.focus(field(name));
    fireEvent.blur(field(name));
  });
  await settle();
};

test("General: the workspace renamed elsewhere keeps its new name, and a name typed here is sent once", async () => {
  const state = seedState({ context: "Acme runs clinics." });
  const { client } = await show(<GeneralScreen />, { state });
  const org = state.me?.organizations[0];
  if (org) org.name = "Acme Labs";
  state.context = "Acme runs clinics in Lisbon.";
  await act(() => client.invalidateQueries({ queryKey: keys.settings(ORG_ID) }));
  await settle();
  await leave("Name");
  await leave("Workspace context");
  expect(asked(state, "orgs.updateSettings")).toEqual([]);
  await type("Name", "Acme Clinics");
  await leave("Name");
  await leave("Name");
  expect(asked(state, "orgs.updateSettings")).toEqual([[ORG_ID, { name: "Acme Clinics" }]]);
});

test("the right hand's budget: changed elsewhere, the field follows", async () => {
  const state = withRightHand(seedState(), { monthlyBudgetUsd: 10 });
  state.aiStatus = { any: true, agents: [{ agentId: LODI_ID, state: "ready" }] };
  const { client } = await show(<RightHandSettingsScreen />, { state });
  expect(field("Monthly budget").value).toBe("10");
  state.agents = state.agents.map((a) => (a.id === LODI_ID ? { ...a, monthlyBudgetUsd: 25 } : a));
  await act(() => client.invalidateQueries({ queryKey: keys.agents(ORG_ID) }));
  await settle();
  expect(field("Monthly budget").value).toBe("25");
});
