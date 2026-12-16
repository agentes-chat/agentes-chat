import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { alertsFixture } from "./alerts-fixture";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(5);
};
async function show() {
  const state = seedState();
  const api = createFakeApi(state);
  const { saved } = alertsFixture(api, state);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  return { saved };
}

test("the board lists open alerts with severity, source, repeats and status, and a row opens its detail", async () => {
  await show();
  const list = within(screen().getByRole("list", { name: "Alertas" }));
  expect(list.getByText("RDS CPU high")).toBeTruthy();
  expect(list.getByText("×12")).toBeTruthy();
  expect(list.getByText("cloudwatch")).toBeTruthy();
  expect(list.queryByText("Payment failed")).toBeNull();
  await click(list.getByRole("button", { name: "RDS CPU high" }));
  expect(list.getByText("Histórico")).toBeTruthy();
  expect(list.getByText("Abrir na origem")).toBeTruthy();
  await click(screen().getByRole("radio", { name: /Resolvidos/ }));
  expect(within(screen().getByRole("list", { name: "Alertas" })).getByText("Payment failed")).toBeTruthy();
});

test("the sidebar keeps alerts channels apart, in Alertas, closed until opened", async () => {
  await show();
  const toggle = screen().getByRole("button", { name: "Alertas" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});

test("a manager's rules start off, and saving needs a name and someone to notify", async () => {
  const { saved } = await show();
  await click(screen().getByRole("button", { name: "Regras de alertas" }));
  const dialog = within(screen().getByRole("dialog"));
  await click(dialog.getByRole("button", { name: "Adicionar regra" }));
  const save = dialog.getByRole("button", { name: "Salvar" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  await act(async () => fireEvent.change(dialog.getByLabelText("Nome"), { target: { value: "On call" } }));
  expect(save.disabled).toBe(true);
  expect(dialog.getByRole("switch", { name: "Deixar regras atribuírem agentes" }).getAttribute("aria-checked")).toBe(
    "false",
  );
  await click(save);
  expect(saved).toHaveLength(0);
});

test("alert rows offer the channel menu and move to favorites", async () => {
  await show();
  await click(screen().getByRole("button", { name: "Alertas" }));
  const row = () => {
    const element = document.querySelector(`[data-channel-row="${ENG_ID}"]`);
    if (!element) throw new Error("Missing alerts channel");
    return element;
  };
  await act(async () => fireEvent.contextMenu(row()));
  await settle(5);
  expect(screen().getByText("Silenciar canal")).toBeTruthy();
  await click(screen().getByText("Adicionar aos favoritos"));
  expect(row()).toBeTruthy();
  await act(async () => fireEvent.contextMenu(row()));
  await settle(5);
  expect(screen().getByText("Tirar dos favoritos")).toBeTruthy();
});
test("managers can save automatic resolution without adding a rule", async () => {
  const { saved } = await show();
  await click(screen().getByRole("button", { name: "Regras de alertas" }));
  const dialog = within(screen().getByRole("dialog"));
  await click(dialog.getByRole("switch", { name: "Resolver alertas informativos automaticamente" }));
  await click(dialog.getByRole("button", { name: "Salvar" }));
  expect(saved[0]).toMatchObject({ autoResolveInfo: true });
});

test("a direct status change uses the post endpoint without expanding the alert", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  alertsFixture(api, state);
  if (!api.forum) throw new Error("Missing forum");
  const endpoint = api.forum(ORG_ID, ENG_ID);
  const calls: unknown[] = [];
  api.forum = () => ({
    ...endpoint,
    patch: async (id, data) => {
      calls.push({ id, data });
      return endpoint.patch(id, data);
    },
  });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  const button = screen().getByRole("button", { name: "Situação · Aberto" });
  await act(async () => {
    button.focus();
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
  });
  await settle(3);
  await click(screen().getByRole("menuitemradio", { name: "Em andamento" }));
  expect(calls).toEqual([{ id: "m-1", data: { status: "in_progress" } }]);
  expect(screen().queryByText("Histórico")).toBeNull();
});

test("select all assigns both visible alerts to a person, and clears the selection", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  alertsFixture(api, state);
  if (!api.forum) throw new Error("Missing forum");
  const endpoint = api.forum(ORG_ID, ENG_ID);
  const calls: unknown[] = [];
  api.forum = () => ({
    ...endpoint,
    patch: async (id, data) => {
      calls.push({ id, data });
      return endpoint.patch(id, data);
    },
  });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  await click(screen().getByRole("radio", { name: /Todos/ }));
  await click(screen().getByRole("checkbox", { name: "Selecionar Payment failed" }));
  await click(screen().getByRole("checkbox", { name: "Selecionar os 2" }));
  const button = screen().getByRole("button", { name: "Responsável" });
  await act(async () => {
    button.focus();
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
  });
  await settle(3);
  const choices = within(screen().getByRole("menu"));
  expect(choices.getAllByRole("menuitemradio")).toHaveLength(3);
  await click(choices.getByRole("menuitemradio", { name: /João/ }));
  expect(calls).toHaveLength(2);
  for (const id of ["m-1", "m-alert-2"]) expect(calls).toContainEqual({ id, data: { assigneeId: "u-joao" } });
  expect(screen().queryByRole("button", { name: "Responsável" })).toBeNull();
});
