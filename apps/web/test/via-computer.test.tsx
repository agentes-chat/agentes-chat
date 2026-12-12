import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError } from "@agenteschat/client";
import { hearRelay } from "@agenteschat/client/lib/relay";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { setNavigateAway } from "@/lib/navigate";
import { rememberSignIn } from "@/lib/relay-retry";
import { openStore, toastAction, toasts } from "./catalog";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * A sign-in through the computer (ADR 0298) in the web's connect dialog: each state says its cause with one way on.
 * The desktop apps' answers come as the person's realtime events; here they are heard directly (`hearRelay`).
 */

const STATE = "fake-state-1";
const AUTHORIZE = `https://auth.example.com/authorize?client_id=c&state=${STATE}`;
const RELAY = "http://127.0.0.1:47823/api/app/connectors/oauth/callback";
let n = 0;

afterEach(() => {
  cleanup();
  setNavigateAway(() => {});
});

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const dialog = () => screen().getByRole("dialog", { name: /pelo seu computador/ });

/** Settings › Connectors with a server by address that answers "through the computer". */
async function world() {
  const pendingId = `pending-${++n}`;
  const state = seedState({ connections: [] });
  const api = createFakeApi(state);
  const asked: unknown[] = [];
  api.customConnectors.connect = async (_orgId, input) => {
    asked.push(input);
    return { status: "oauth", authorizeUrl: AUTHORIZE, via: "computer", pendingId };
  };
  const completed: unknown[] = [];
  api.connectors.completeOAuth = async (_orgId, input) => {
    completed.push(input);
    throw new ApiError(409, "oauth.link_expired", "This authorization link is invalid or expired");
  };
  const left: string[] = [];
  setNavigateAway((url) => left.push(url));
  await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
  await settle(8);
  const store = await openStore();
  await click(within(store).getByRole("button", { name: "Conectar pelo endereço" }));
  await settle(2);
  const form = screen().getByRole("dialog", { name: /^Conectar pelo endereço/ });
  await type(within(form).getByLabelText("Endereço do servidor MCP"), "https://mcp.tickets.example.com/mcp");
  await click(within(form).getByRole("button", { name: "Conectar" }));
  await settle(4);
  return { pendingId, api, asked, completed, left };
}

describe("connecting through the computer", () => {
  test("the dialog stays and says why; the service's page opens in a tab of its own, at once on the click", async () => {
    const w = await world();
    expect(w.left).toEqual([]);
    expect(dialog().textContent).toContain(
      "só devolve o login para um app no seu computador. O app do agentes.chat recebe e termina a conexão.",
    );
    const opened: string[] = [];
    const before = window.open;
    window.open = ((url: string) => {
      opened.push(url);
      return null;
    }) as typeof window.open;
    try {
      await click(within(dialog()).getByRole("button", { name: /^Continuar em/ }));
    } finally {
      window.open = before;
    }
    expect(opened).toEqual([AUTHORIZE]);
    expect(dialog().textContent).toContain("Aguardando");
  });

  test("a desktop app that answered is named, never 'this computer', and can open it there", async () => {
    const w = await world();
    await act(async () =>
      hearRelay({ type: "connector.relay.ready", pendingId: w.pendingId, device: "Example Mac", deviceId: "d1" }),
    );
    expect(dialog().textContent).toContain("O app do agentes.chat está pronto em Example Mac.");
    const logged: unknown[] = [];
    w.api.connectors.relayOpen = async (_orgId, input) => void logged.push(input);
    await click(within(dialog()).getByRole("button", { name: "Abrir em Example Mac" }));
    await settle(2);
    expect(logged).toEqual([{ pendingId: w.pendingId, authorizeUrl: AUTHORIZE, deviceId: "d1" }]);
    expect(dialog().textContent).toContain("Aberto em Example Mac. Termine o login por lá.");
  });

  test("its port taken on that computer: said, with the address to paste in sight", async () => {
    const w = await world();
    await act(async () =>
      hearRelay({
        type: "connector.relay.ready",
        pendingId: w.pendingId,
        device: "Example PC",
        deviceId: "d2",
        busy: true,
      }),
    );
    expect(dialog().textContent).toContain("O app não conseguiu receber o login em Example PC");
    expect(within(dialog()).getByLabelText("Endereço dessa página")).toBeTruthy();
  });

  test("the vendor said no through the app: the dialog stops waiting, says it, and starts again the same way", async () => {
    const w = await world();
    await act(async () => hearRelay({ type: "connector.relay.done", pendingId: w.pendingId, error: "cancelled" }));
    expect(dialog().textContent).toContain("não terminou o login.");
    await click(within(dialog()).getByRole("button", { name: "Começar de novo" }));
    await settle(4);
    expect(w.asked.at(-1)).toMatchObject({ viaComputer: true });
  });

  test("connected through the app: the dialog closes and says so", async () => {
    const w = await world();
    await act(async () =>
      hearRelay({ type: "connector.relay.done", pendingId: w.pendingId, connectionId: "c1", outcome: "connected" }),
    );
    await settle(2);
    expect(screen().queryByRole("dialog", { name: /pelo seu computador/ })).toBeNull();
    expect(toasts().at(-1)).toContain("conectado");
  });

  test("a pasted address: the wrong one is said without echoing it; an expired sign-in offers to start again", async () => {
    const w = await world();
    const paste = async (text: string) => {
      const summary = dialog().querySelector("summary");
      if (summary && !summary.parentElement?.hasAttribute("open")) await click(summary);
      await type(within(dialog()).getByLabelText("Endereço dessa página"), text);
      await click(within(dialog()).getByRole("button", { name: "Concluir" }));
      await settle(3);
    };
    await paste("https://evil.example.com/?code=secret-code");
    expect(dialog().textContent).toContain("Esse não é o endereço para onde");
    expect(document.body.textContent).not.toContain("secret-code");
    expect(w.completed).toEqual([]);
    await paste(`${RELAY}?state=${STATE}&code=pasted-code&iss=${encodeURIComponent("https://auth.example.com")}`);
    expect(w.completed).toEqual([{ state: STATE, code: "pasted-code", iss: "https://auth.example.com" }]);
    expect(document.body.textContent).not.toContain("pasted-code");
    expect(within(dialog()).getByLabelText("Endereço dessa página")).toHaveProperty("value", "");
    expect(dialog().textContent).toContain("Esse login expirou.");
    expect(within(dialog()).getByRole("button", { name: "Começar de novo" })).toBeTruthy();
  });

  test("it didn't work either: the ways an admin has left (their own app)", async () => {
    await world();
    await click(within(dialog()).getByRole("button", { name: /^Continuar em/ }));
    await click(within(dialog()).getByRole("button", { name: "Não deu certo" }));
    await settle(2);
    const form = screen().getByRole("dialog", { name: /^Conectar pelo endereço/ });
    expect(form.textContent).toContain("só deixa entrar apps que aprovou");
  });
});

test("refused by a server's registration: 'Conectar pelo computador' asks again through the computer", async () => {
  const state = seedState({ connections: [] });
  const api = createFakeApi(state);
  const asked: { viaComputer?: boolean }[] = [];
  api.customConnectors.connect = async (_orgId, input) => {
    asked.push(input);
    return input.viaComputer
      ? { status: "oauth", authorizeUrl: AUTHORIZE, via: "computer", pendingId: "pending-refused" }
      : { status: "needs_key", reason: "not_approved" };
  };
  await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
  await settle(8);
  const store = await openStore();
  await click(within(store).getByRole("button", { name: "Conectar pelo endereço" }));
  await settle(2);
  const form = screen().getByRole("dialog", { name: /^Conectar pelo endereço/ });
  await type(within(form).getByLabelText("Endereço do servidor MCP"), "https://mcp.tickets.example.com/mcp");
  await click(within(form).getByRole("button", { name: "Conectar" }));
  await settle(4);
  await click(within(form).getByRole("button", { name: "Conectar pelo computador" }));
  await settle(4);
  expect(asked.map((a) => a.viaComputer === true)).toEqual([false, true]);
  expect(dialog()).toBeTruthy();
});

test("back from a server's page without connecting: one notice offers the computer's way", async () => {
  rememberSignIn({ serverUrl: "https://mcp.tickets.example.com/mcp", name: "Tickets" });
  const state = seedState({ connections: [] });
  const api = createFakeApi(state);
  const asked: { viaComputer?: boolean; serverUrl: string }[] = [];
  api.customConnectors.connect = async (_orgId, input) => {
    asked.push(input);
    return { status: "oauth", authorizeUrl: AUTHORIZE, via: "computer", pendingId: "pending-back" };
  };
  await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
  await settle(8);
  expect(toasts()).toContain(
    "Tickets recusou o endereço de volta? Conecte pelo app no computador.Conectar pelo computador",
  );
  await toastAction("Conectar pelo computador");
  await settle(2);
  const form = screen().getByRole("dialog", { name: /^Conectar pelo endereço/ });
  await click(within(form).getByRole("button", { name: "Conectar" }));
  await settle(4);
  expect(asked).toMatchObject([{ serverUrl: "https://mcp.tickets.example.com/mcp", viaComputer: true }]);
});

test("the tab it opened says how it ended, with Fechar", async () => {
  await renderApp("/conectado?connected=custom&outcome=connected", { api: createFakeApi(seedState({})) });
  await settle(4);
  expect(document.body.textContent).toContain("Conectado. Pode fechar esta aba.");
  cleanup();
  await renderApp("/conectado?connector_error=connector.wrong_issuer", { api: createFakeApi(seedState({})) });
  await settle(4);
  expect(document.body.textContent).toContain("voltou de um servidor diferente");
  expect(document.body.textContent).toContain("Volte ao agentes.chat para tentar de novo.");
});
