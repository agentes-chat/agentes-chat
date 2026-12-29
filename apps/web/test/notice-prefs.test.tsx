import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** Settings › Notifications: how much notifies in one choice, and each kind on its own (ADR 0071 §8). */

afterEach(cleanup);

const click = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(8);
};
const level = (name: string) => screen().getByRole("radio", { name });
const kind = (name: string) => screen().getByRole("switch", { name });
const on = (el: HTMLElement) => el.getAttribute("aria-checked") === "true";

test("only people leaves on what people say and what waits; one kind changed by hand is my own mix", async () => {
  await renderApp(`/org/${ORG_ID}/settings/notifications`, { api: createFakeApi(seedState()) });
  await settle(8);
  expect(on(level("Pessoas e agentes"))).toBe(true);

  await click(level("Só pessoas"));
  const names = ["Menções", "Mensagens diretas", "Esperando você", "Mensagens diretas de agentes"];
  expect(names.map((n) => on(kind(n)))).toEqual([true, true, true, false]);
  expect(on(kind("O que as rotinas entregam"))).toBe(false);

  await click(kind("Mensagens diretas de agentes"));
  expect(["Só pessoas", "Pessoas e agentes", "Tudo"].some((n) => on(level(n)))).toBe(false);
  screen().getByText("Do seu jeito, com as escolhas abaixo");
});
