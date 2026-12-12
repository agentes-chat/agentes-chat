import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { openConnection } from "./catalog";
import { createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// An app that keeps other people's records (ADR 0294): runs someone outside started read it only with a person's yes,
// unless an admin turns on "Conversas de fora podem ler" on its connection, or its server limits such reads itself.

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};

/** A CRM-like connection as the server lists it, with what it says of outside runs. */
function crmState(outside: { keepsPeople: boolean; openToOutside?: boolean; scopesOutside?: boolean }) {
  const state = seedState({ connections: [] });
  state.connections.push({
    id: "conn-crm",
    connector: "sentry",
    label: "Sentry",
    serverUrl: "https://mcp.sentry.dev/mcp",
    authType: "api_key",
    accountLabel: null,
    tokenExpiresAt: null,
    createdAt: NOW.toISOString(),
    revokedAt: null,
    ownerUserId: null,
    openToOutside: false,
    scopesOutside: false,
    ...outside,
  });
  return state;
}

const openConnectors = async (state: ReturnType<typeof seedState>) => {
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
  await settle(8);
  return openConnection("Sentry");
};

describe("Conversas de fora podem ler, on a connection's page", () => {
  test("an app that keeps other people's records: one switch, off, that an admin turns on", async () => {
    const state = crmState({ keepsPeople: true });
    const dialog = await openConnectors(state);
    const toggle = within(dialog).getByRole("switch", { name: /Conversas de fora podem ler/ });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await click(toggle);
    expect(state.calls.find((c) => c.method === "connectors.setOpenToOutside")?.args).toEqual([
      ORG_ID,
      "conn-crm",
      true,
    ]);
  });

  test("a server that limits outside reads itself says so instead; an app of the team's own work shows nothing", async () => {
    const scoped = await openConnectors(crmState({ keepsPeople: true, scopesOutside: true }));
    expect(within(scoped).queryByRole("switch", { name: /Conversas de fora/ })).toBeNull();
    expect(scoped.textContent).toContain("Este servidor limita sozinho o que conversas de fora leem.");
    cleanup();
    const team = await openConnectors(crmState({ keepsPeople: false }));
    expect(team.textContent).not.toContain("Conversas de fora");
  });
});

describe("the card of a read someone outside asked for", () => {
  test("says why it asks, and an admin lets outside conversations read the app from it", async () => {
    const state = seedState();
    const first = state.approvals[0];
    if (!first) throw new Error("no approval");
    Object.assign(first, { outsideRead: { app: "HubSpot", connectionId: "conn-hubspot" } });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = screen().getAllByRole("group", { name: "Pedido de aprovação" })[0] as HTMLElement;
    expect(card.textContent).toContain(
      "perguntam antes de ler apps que guardam dados de outras pessoas, como HubSpot. Um admin pode liberar a leitura desta conexão nessas execuções.",
    );
    await click(within(card).getByRole("button", { name: "Liberar HubSpot para conversas de fora" }));
    expect(state.calls.find((c) => c.method === "connectors.setOpenToOutside")?.args).toEqual([
      ORG_ID,
      "conn-hubspot",
      true,
    ]);
  });
});
