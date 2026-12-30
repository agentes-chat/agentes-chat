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
  const lines = dialog.getAllByRole("listitem").map((line) => line.textContent);
  expect(lines[3]).toMatch(/^Firefox · Windows · Senha.+ \d\d:\d\d198\.51\.100\.9$/);
  expect(lines[1]).toMatch(/^app agentes · iOS · Por outro aparelho/);
  expect(dialog.getAllByRole("img", { name: "Portugal" })).toHaveLength(1);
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

test("a long address is short in its line, whole in its detail and when copied; no country, no flag", async () => {
  const state = seedState();
  const address = "2001:db8:4f3a:9c1e:7d20:11ff:fe82:a4b6";
  state.recentSignIns = SIGN_INS.map((s) => ({ ...s, address, country: null, countryName: null }));
  await renderApp(ACCOUNT, { api: createFakeApi(state) });
  await settle(6);
  await click(row() as HTMLElement);
  await settle(6);
  const dialog = within(screen().getByRole("dialog"));
  const [short] = dialog.getAllByText("2001:db8:…:a4b6");
  expect(dialog.queryAllByRole("img")).toHaveLength(0);
  expect(short?.closest("[aria-description]")?.getAttribute("aria-description")).toEndWith(address);
  window.getSelection()?.selectAllChildren(short as HTMLElement);
  let copied = "";
  fireEvent.copy(short as HTMLElement, { clipboardData: { setData: (_: string, text: string) => (copied = text) } });
  expect(copied).toBe(address);
});

test("two addresses that look alike when short are copied each as its own", async () => {
  const state = seedState();
  const addresses = ["2001:db8:1111:2222:3333:4444:5555:1", "2001:db8:aaaa:bbbb:cccc:dddd:eeee:1"];
  state.recentSignIns = SIGN_INS.slice(0, 2).map((s, i) => ({ ...s, address: addresses[i] ?? null }));
  await renderApp(ACCOUNT, { api: createFakeApi(state) });
  await settle(6);
  await click(row() as HTMLElement);
  await settle(6);
  const list = within(screen().getByRole("dialog")).getByRole("list");
  expect(list.textContent?.match(/2001:db8:…:1/g)).toHaveLength(2);
  window.getSelection()?.selectAllChildren(list);
  let copied = "";
  fireEvent.copy(list, { clipboardData: { setData: (_: string, text: string) => (copied = text) } });
  expect(addresses.map((address) => copied.split(address).length - 1)).toEqual([1, 1]);
});

test("a name with no room takes the addresses', then the hours', and only then is written smaller", async () => {
  const state = seedState();
  state.recentSignIns = SIGN_INS;
  // The last step at which one of the names is still cut.
  let cutUntil = 0;
  const cut = (el: Element) => el.matches(".signins__name") && el.textContent === "App de computador";
  const width = Object.getOwnPropertyDescriptor(Element.prototype, "scrollWidth") as PropertyDescriptor;
  Object.defineProperty(Element.prototype, "scrollWidth", {
    configurable: true,
    get(this: Element) {
      return cut(this) && Number(this.closest("ul")?.dataset.step) <= cutUntil ? 120 : 0;
    },
  });
  try {
    for (cutUntil of [-1, 0, 1, 2, 3]) {
      await renderApp(ACCOUNT, { api: createFakeApi(state) });
      await settle(6);
      await click(row() as HTMLElement);
      await settle(6);
      const list = within(screen().getByRole("dialog")).getByRole("list");
      expect(list.dataset.step).toBe(String(Math.min(cutUntil + 1, 3)));
      cleanup();
    }
  } finally {
    Object.defineProperty(Element.prototype, "scrollWidth", width);
  }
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
