import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const open = async (computers: { name: string; saysUsage: boolean }[]) => {
  const state = seedState();
  const api = createFakeApi(state);
  for (const c of computers) fakeMachinesOf.get(api)?.pair(c);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  const nav = within(document.getElementById("app-nav") as HTMLElement);
  return { state, panel: nav.queryByRole("region", { name: /CPU e memória em uso agora/ }) };
};

test("the sidebar's foot says how much of the computer's CPU and memory is in use", async () => {
  const { panel } = await open([{ name: "Estúdio", saysUsage: true }]);
  if (!panel) throw new Error("no panel");
  expect(panel.getAttribute("aria-label")).toContain("Estúdio");
  expect(within(panel).getByRole("meter", { name: "CPU" }).getAttribute("aria-valuenow")).toBe("23");
  expect(within(panel).getByRole("meter", { name: "Memória" }).getAttribute("aria-valuenow")).toBe("41");
});

test("a computer the person may not read, or that can't say, is never asked", async () => {
  const { state, panel } = await open([{ name: "Estúdio", saysUsage: false }]);
  expect(panel).toBeNull();
  expect(state.calls.some((c) => c.method === "machines.usage")).toBe(false);
});

test("with several computers and none of them this one, the sidebar picks none", async () => {
  const { panel } = await open([
    { name: "Estúdio", saysUsage: true },
    { name: "Servidor", saysUsage: true },
  ]);
  expect(panel).toBeNull();
});
