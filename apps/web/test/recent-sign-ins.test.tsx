import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";
import { SIGN_INS } from "./sign-ins";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const ACCOUNT = `/org/${ORG_ID}/settings/account`;
const row = () => screen().queryByRole("button", { name: /^Entradas recentes/ });

test("Sua conta › Entradas recentes: with what, how and from where, and the two ways out", async () => {
  const state = seedState();
  state.recentSignIns = SIGN_INS;
  state.refusedSignIns = 3;
  await renderApp(ACCOUNT, { api: createFakeApi(state) });
  await settle(6);
  await click(row() as HTMLElement);
  await settle(6);
  const dialog = within(screen().getByRole("dialog"));
  expect(dialog.getByText("Firefox · Windows")).toBeTruthy();
  expect(dialog.getByText(/Senha\s*Portugal · 198\.51\.100\.9/)).toBeTruthy();
  expect(dialog.getByText("app agentes · iOS")).toBeTruthy();
  expect(dialog.getAllByText("Este aparelho")).toHaveLength(1);
  expect(dialog.getByText("3 senhas ou códigos errados nos últimos 7 dias.")).toBeTruthy();
  await click(dialog.getByRole("button", { name: "Sair dos outros aparelhos" }));
  await settle(4);
  expect(state.othersSignedOut).toBe(true);
  expect(document.querySelector(".ac-toast")?.textContent).toContain("Você saiu dos outros aparelhos.");
  await click(dialog.getByRole("button", { name: "Criar uma senha nova" }));
  await settle(6);
  expect(document.querySelector("#add-password")).not.toBeNull();
});

test("two-step sign-in and the recent sign-ins stand together, under the password", async () => {
  const state = seedState();
  if (state.me) state.me = { ...state.me, user: { ...state.me.user, twoStep: false } };
  state.recentSignIns = SIGN_INS;
  await renderApp(ACCOUNT, { api: createFakeApi(state) });
  await settle(6);
  const card = (row() as HTMLElement).closest(".ac-card")?.textContent ?? "";
  expect(card).toMatch(/Criar uma senha nova\s*Verificação em duas etapas\s*Desligada\s*Entradas recentes/);
});

test("a server from before the records offers no such row", async () => {
  await renderApp(ACCOUNT, { api: createFakeApi(seedState()) });
  await settle(6);
  expect(row()).toBeNull();
});
