import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { UsageOverviewPeriod } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, fakeUsageOverview, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * Configurações › IA e uso › Uso (ADR 0296): the first tab answers whether the agents' AI lasts until it renews, then
 * how much was used in a period (the one choice on it), by model and agent; what bills per use stays under it.
 */

afterEach(() => cleanup());

/** Text with Intl's no-break spaces as plain ones ("US$ 77,00"). */
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s/g, " ");

test("Uso comes first: the answer, the window's chart, how much was used by model and agent", async () => {
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(seedState()) });
  await settle(6);
  const tabs = within(screen().getByRole("tablist", { name: "IA e uso" })).getAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["Uso", "Contas de IA", "Pessoas"]);
  expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");

  const answer = screen().getByRole("region", { name: "Situação" });
  expect(text(answer)).toContain("Tudo certo");
  expect(within(answer).getByRole("heading", { level: 2 }).textContent).toMatch(/aguenta até renovar\.$/);
  expect(within(answer).getByRole("img", { name: /até agora e no ritmo de hoje$/ })).toBeTruthy();
  // Nothing runs out: no way to connect another account here.
  expect(within(answer).queryByRole("button", { name: "Conectar outra conta" })).toBeNull();

  const used = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(text(used)).toMatch(/tokens em \S+/);
  expect(text(used)).toContain("≈ US$ 77,00 pelo preço da API, que os planos já cobrem.");
  const lists = within(used).getAllByRole("list");
  expect(lists.map((l) => [...l.querySelectorAll(".uso-parts__name")].map((n) => n.textContent))).toEqual([
    ["Opus 5.5", "Sonnet 5.5"],
    ["Ada", "Atlas"],
  ]);
  expect(within(used).getByRole("img", { name: "Tokens por dia e por modelo" })).toBeTruthy();
  expect(text(used)).toContain("Lido do cache");
});

test("a plan that runs out says when, and offers another account", async () => {
  const state = seedState();
  state.usageOverview = (money, period) => {
    const view = fakeUsageOverview(money, period);
    const outlook = view.outlook;
    if (!outlook) return view;
    return {
      ...view,
      outlook: {
        ...outlook,
        short: true,
        used: 80,
        ends: 140,
        full: new Date(Date.now() + 26 * 3_600_000).toISOString(),
      },
    };
  };
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
  await settle(6);
  const answer = screen().getByRole("region", { name: "Situação" });
  expect(text(answer)).toContain("Vai faltar");
  expect(within(answer).getByRole("heading", { level: 2 }).textContent).toMatch(/chega ao limite .+, por volta das/);
  expect(within(answer).getByRole("button", { name: "Conectar outra conta" })).toBeTruthy();
});

test("the period is the one choice: another one asks for its own numbers", async () => {
  const state = seedState();
  const asked: UsageOverviewPeriod[] = [];
  const api = createFakeApi(state);
  const overview = api.orgs.usageOverview;
  api.orgs.usageOverview = async (orgId, period) => {
    asked.push(period ?? "month");
    return overview(orgId, period);
  };
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api });
  await settle(6);
  const used = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(within(used).queryAllByRole("radiogroup")).toHaveLength(0);
  const period = within(used).getByRole("combobox", { name: "Período" });
  expect(period.textContent).toBe("Este mês");
  period.focus();
  await act(async () => fireEvent.keyDown(period, { key: "Enter" }));
  await act(async () => fireEvent.click(screen().getByRole("option", { name: "Últimos 7 dias" })));
  await settle(6);
  expect(asked).toEqual(["month", "last7"]);
  const week = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(text(week)).toContain("tokens nos últimos 7 dias");
  expect(week.querySelectorAll(".uso-days__col")).toHaveLength(7);
  expect(week.querySelector(".uso-days__ghost")).toBeNull();
});
