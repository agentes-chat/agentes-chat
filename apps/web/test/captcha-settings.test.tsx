import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ApiClient } from "@agenteschat/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { ApiProvider } from "@/api/context";
import { CaptchaSettingsSection } from "@/components/CaptchaSettings";
import { OrgProvider } from "@/components/org-context";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

async function goComponent(change: (settings: Awaited<ReturnType<ApiClient["captcha"]["get"]>>) => void = () => {}) {
  const state = seedState();
  const api = createFakeApi(state);
  const base = await api.captcha.get(ORG_ID);
  api.captcha.get = async () => {
    const next = structuredClone(base);
    change(next);
    return next;
  };
  const me = await api.account.me();
  const org = me?.organizations[0];
  if (!me || !org) throw new Error("missing workspace fixture");
  render(
    <ApiProvider client={api}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <OrgProvider org={org} me={me}>
          <CaptchaSettingsSection />
        </OrgProvider>
      </QueryClientProvider>
    </ApiProvider>,
  );
  await settle(8);
  return { state, api };
}

async function go() {
  const state = seedState();
  const r = await renderApp(`/org/${ORG_ID}/settings/captcha`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
}

describe("Challenge recovery settings", () => {
  test("default-on for HTTPS sites, allowance and disclosures with no secrets", async () => {
    const { state } = await go();
    const body = within(document.querySelector(".settings__body") as HTMLElement);
    expect(body.getByRole("switch", { name: "Recuperação automática" }).getAttribute("aria-checked")).toBe("true");
    expect(body.getByText("Todos os sites HTTPS")).toBeTruthy();
    expect(body.getByText("Franquia mensal")).toBeTruthy();
    expect(body.getByText("Dados compartilhados com o provedor de verificação")).toBeTruthy();
    expect(document.body.textContent).not.toContain("sk-");
    expect(document.body.textContent).not.toContain("user agent value");
    expect(document.body.textContent).not.toContain("operator blocklist");
    expect(state.calls.some((call) => call.method === "captcha.get")).toBe(true);
  });

  test("component: unavailable provider and exhausted allowance are distinct", async () => {
    await goComponent((settings) => {
      settings.policy.providerConfigured = false;
    });
    expect(document.body.textContent).toContain("não está disponível");
    await goComponent((settings) => {
      settings.usage.remainingNanoUsd = 0;
    });
    expect(document.body.textContent).toContain("franquia deste mês acabou");
  });

  test("component: opt-out sends only enabled and renders no secrets", async () => {
    const { state } = await goComponent();
    await act(async () => fireEvent.click(screen().getByRole("switch", { name: "Recuperação automática" })));
    await settle(5);
    expect(state.calls.findLast((call) => call.method === "captcha.save")?.args).toEqual([ORG_ID, { enabled: false }]);
    expect(screen().queryByDisplayValue(/token|secret|response/i)).toBeNull();
    expect(screen().queryByRole("textbox")).toBeNull();
    expect(document.body.textContent).not.toContain("provider-response-body");
  });

  test("opt-out sends only the enabled field", async () => {
    const { state } = await go();
    await act(async () => fireEvent.click(screen().getByRole("switch", { name: "Recuperação automática" })));
    await settle(5);
    expect(state.calls.findLast((call) => call.method === "captcha.save")?.args).toEqual([ORG_ID, { enabled: false }]);
  });
});
