import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { AiAccounts } from "@agenteschat/client";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, type FakeState, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  setSystemTime();
  cleanup();
  localStorage.clear();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

const account = (id: string, over: Partial<AiAccounts["accounts"][number]>): AiAccounts["accounts"][number] => ({
  id,
  kind: "claude_code",
  label: id,
  named: true,
  email: `${id}@example.com`,
  plan: null,
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: ["Ada"],
  usage: null,
  provider: null,
  keyHint: null,
  machineId: "machine_1",
  computer: "MacBook",
  ...over,
});
const used = (usedPercent: number): NonNullable<AiAccounts["accounts"][number]["usage"]> => ({
  windows: [{ kind: "five_hour", usedPercent, resetsAt: "2099-01-01T15:40:00.000Z" }],
  source: "probe",
  at: new Date().toISOString(),
});

async function app(accounts: AiAccounts["accounts"]) {
  const state: FakeState = seedState();
  const api = createFakeApi(state);
  fakeMachinesOf.get(api)?.setAiAccounts({ accounts, computers: [] });
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  return { ...r, state };
}

const column = () => within(screen().getByRole("toolbar", { name: "Ferramentas" }));
const button = () => column().getByRole("button", { name: /^Limites de IA e atalhos/ });

describe("the tool column's plans button", () => {
  test("speaks for the fullest plan, and its panel has every plan and the ways to the settings", async () => {
    const { router, state } = await app([
      account("Trabalho", { usage: used(40) }),
      account("Pesquisa", { kind: "codex", usage: used(91) }),
      account("MiniMax", { provider: "minimax" }),
    ]);
    expect(button().getAttribute("aria-label")).toContain("Pesquisa: ");
    expect(button().getAttribute("aria-label")).toContain("91%");
    expect(button().querySelector(".ac-brand")?.getAttribute("data-mark")).toBe("openai");

    await click(button());
    const panel = within(screen().getByRole("dialog", { name: "Limites de IA e atalhos" }));
    expect(state.calls.some((c) => c.method === "machines.refreshAccountUsage")).toBe(true);
    expect(panel.getByRole("link", { name: /Trabalho.*40%/ })).toBeTruthy();
    expect(panel.getByRole("link", { name: /Pesquisa.*91%/ })).toBeTruthy();
    expect(panel.getByRole("link", { name: /MiniMax.*MiniMax não mostra o uso por aqui/ })).toBeTruthy();
    const base = `/org/${ORG_ID}/settings`;
    const to = (name: string) => panel.getByRole("link", { name }).getAttribute("href");
    expect(to("Configurações do workspace")).toBe(base);
    expect(to("Sua conta")).toBe(`${base}/account`);
    expect(to("IA e uso")).toBe(`${base}/usage?tab=accounts`);
    expect(to("Dispositivos")).toBe(`${base}/devices`);

    await click(panel.getByRole("link", { name: /Trabalho/ }));
    expect(router.state.location.pathname).toBe(`${base}/usage`);
    expect(screen().queryByRole("dialog", { name: "Limites de IA e atalhos" })).toBeNull();
  });

  test("stops speaking for a reading that went stale while the sidebar sat open", async () => {
    await app([account("Trabalho", { usage: used(40) })]);
    expect(button().getAttribute("aria-label")).toContain("Trabalho: ");
    setSystemTime(new Date(Date.now() + 7 * 3_600_000));
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(button().getAttribute("aria-label")).toBe("Limites de IA e atalhos");
  });

  test("with no plan to speak for it still opens the settings, shrunk to the column too", async () => {
    await app([]);
    expect(button().getAttribute("aria-label")).toBe("Limites de IA e atalhos");
    await click(screen().getByRole("button", { name: "Minimizar barra lateral" }));
    await click(button());
    const panel = within(screen().getByRole("dialog", { name: "Limites de IA e atalhos" }));
    expect(panel.getAllByRole("link")).toHaveLength(4);
  });
});
