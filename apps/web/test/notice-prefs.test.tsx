import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ATLAS_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** Settings › Notifications: how much notifies in one choice, and each kind on its own (ADR 0071 §8). */

afterEach(cleanup);

const click = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(8);
};
/** A level by its name: what it holds is said beside it, in the same choice. */
const level = (name: string) =>
  screen().getByRole("radio", { name: new RegExp(`^${name} ?(Menções|Também|Pessoas, cargos)`) });
const kind = (name: string) => screen().getByRole("switch", { name });
const on = (el: HTMLElement) => el.getAttribute("aria-checked") === "true";

test("only people leaves on what people say and what waits; one kind changed by hand is my own mix", async () => {
  await renderApp(`/org/${ORG_ID}/settings/notifications`, { api: createFakeApi(seedState()) });
  await settle(8);
  expect(on(level("Pessoas e agentes"))).toBe(true);

  await click(level("Pessoas"));
  const names = ["Menções", "Mensagens diretas", "Esperando você", "Mensagens diretas de agentes"];
  expect(names.map((n) => on(kind(n)))).toEqual([true, true, true, false]);
  expect(on(kind("Resultados de rotinas"))).toBe(false);

  await click(kind("Mensagens diretas de agentes"));
  expect(["Pessoas", "Pessoas e agentes", "Tudo"].some((n) => on(level(n)))).toBe(false);
  screen().getByText(/^Personalizado/);
});

test("picked by name in a dialog: only who was added notifies, and the row says who and opens it again", async () => {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/settings/notifications`, { api: createFakeApi(state) });
  await settle(8);
  const dialog = () => within(screen().getByRole("dialog", { name: "Receber notificações de" }));
  const save = () => dialog().getByRole("button", { name: "Salvar" });
  const add = async (name: RegExp) => {
    await click(dialog().getByRole("combobox", { name: "Adicionar pessoas, cargos ou agentes" }));
    await click(screen().getByRole("option", { name }));
  };
  await click(level("Selecionados"));
  // Nobody would be silence: there is nothing to save yet, and leaving changes nothing.
  expect(save()).toHaveProperty("disabled", true);
  await add(/^João/);
  await click(dialog().getByRole("button", { name: "Cancelar" }));
  expect(on(level("Pessoas e agentes"))).toBe(true);

  await click(level("Selecionados"));
  await add(/^Atlas/);
  await click(save());
  const calls = state.calls.filter((c) => c.method === "notifications.setPrefFrom");
  const only = { allPeople: false, allAgents: false, roleIds: [], userIds: [], agentIds: [ATLAS_ID] };
  expect(calls.map((c) => c.args[1])).toEqual([only]);
  expect(on(level("Selecionados"))).toBe(true);
  kind("Mensagens diretas de agentes");
  kind("Esperando você");
  expect(screen().queryByRole("switch", { name: "Mensagens diretas" })).toBeNull();

  // Every agent takes Atlas's place on the list.
  await click(screen().getByRole("button", { name: /Receber notificações de.*Atlas/ }));
  await add(/^Todos os agentes/);
  expect(dialog().queryByText("Atlas")).toBeNull();
});
