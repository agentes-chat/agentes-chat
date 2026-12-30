import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Channel } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { openRoutine, renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const ALPHA = "ch-alpha";
const BETA = "ch-beta";
const SHARED = "ch-shared";
const NO_POST = "ch-no-post";

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const key = async (el: Element, k: string) => {
  await act(async () => {
    fireEvent.keyDown(el, { key: k });
    fireEvent.keyUp(el, { key: k });
  });
  await settle(1);
};

const channel = (id: string, name: string): Channel => ({
  id,
  name,
  topic: "",
  visibility: "public",
  isMember: true,
  createdAt: new Date().toISOString(),
});

/** Ada delivers to #alpha and #shared; Atlas to #beta and #shared. Both only deliver where the viewer may post. */
const fixture = () => {
  const state = seedState();
  const noPost = { ...channel(NO_POST, "no-post"), can: { post: false, callAgents: true, manage: false } };
  state.channels.push(channel(ALPHA, "alpha"), channel(BETA, "beta"), channel(SHARED, "shared"), noPost);
  state.channelMembers[ALPHA] = [
    { type: "person", id: "u-walter" },
    { type: "agent", id: ADA_ID },
  ];
  state.channelMembers[BETA] = [
    { type: "person", id: "u-walter" },
    { type: "agent", id: ATLAS_ID },
  ];
  state.channelMembers[SHARED] = [
    { type: "person", id: "u-walter" },
    { type: "agent", id: ADA_ID },
    { type: "agent", id: ATLAS_ID },
  ];
  state.channelMembers[NO_POST] = [
    { type: "person", id: "u-walter" },
    { type: "agent", id: ADA_ID },
  ];
  return state;
};

const open = async (prepare?: (api: ReturnType<typeof createFakeApi>) => Promise<unknown> | unknown) => {
  const state = fixture();
  const api = createFakeApi(state);
  await prepare?.(api);
  await renderApp(`/org/${ORG_ID}/routines`, { api });
  await settle(8);
  return { state, api };
};

const openCreate = async () => {
  await click(screen().getByRole("button", { name: "Criar" }));
  await settle(6);
  return screen().getByRole("dialog", { name: "Nova rotina" });
};

const optionsOf = async (combobox: HTMLElement) => {
  combobox.focus();
  await key(combobox, "Enter");
  return screen().getByRole("listbox");
};

const closeOptions = async () => {
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  await settle(2);
};

const pick = async (combobox: HTMLElement, option: string | RegExp) => {
  combobox.focus();
  await key(combobox, "Enter");
  await click(within(screen().getByRole("listbox")).getByRole("option", { name: option }));
  await settle(3);
};

describe("Rotinas: destinos filtrados pelo agente e pelo viewer", () => {
  test("Nova rotina: só canais do agente e do viewer, e trocar de agente limpa e exige escolha explícita", async () => {
    const { api } = await open();
    const dialog = await openCreate();
    const where = () => within(dialog).getByRole("combobox", { name: "Onde entrega" });

    expect(where().textContent).toBe("#eng");
    let list = await optionsOf(where());
    expect(within(list).getByRole("option", { name: "#alpha" })).toBeTruthy();
    expect(within(list).getByRole("option", { name: "#shared" })).toBeTruthy();
    expect(within(list).queryByRole("option", { name: "#beta" })).toBeNull();
    expect(within(list).queryByRole("option", { name: "#no-post" })).toBeNull();
    await closeOptions();

    await pick(within(dialog).getByRole("combobox", { name: "Quem faz" }), /^Atlas/);
    await settle(5);
    expect(where().textContent).toBe("Escolha onde entrega");
    list = await optionsOf(where());
    expect(within(list).getByRole("option", { name: "#beta" })).toBeTruthy();
    expect(within(list).getByRole("option", { name: "#shared" })).toBeTruthy();
    expect(within(list).queryByRole("option", { name: "#alpha" })).toBeNull();
    await closeOptions();

    await type(within(dialog).getByLabelText("O que fazer"), "Resuma o canal compartilhado.");
    await click(within(dialog).getByRole("button", { name: "Criar rotina" }));
    await settle(4);
    expect(where().getAttribute("aria-invalid")).toBe("true");
    expect((await api.routines.list(ORG_ID)).some((r) => r.prompt === "Resuma o canal compartilhado.")).toBe(false);

    await pick(where(), "#shared");
    await click(within(dialog).getByRole("button", { name: "Criar rotina" }));
    await settle(8);
    const made = (await api.routines.list(ORG_ID)).find((r) => r.prompt === "Resuma o canal compartilhado.");
    expect(made?.agentId).toBe(ATLAS_ID);
    expect(made?.target).toEqual({ type: "channel", channelId: SHARED });
  });

  test("Nova rotina: sem canais para o agente mostra o aviso de vazio e mantém DM e Drive", async () => {
    await open((api) => {
      api.agents.channels = async () => [];
    });
    const dialog = await openCreate();
    const where = within(dialog).getByRole("combobox", { name: "Onde entrega" });
    expect(dialog.textContent).toContain(
      "Este agente não está em nenhum canal em que você possa entregar. Escolha uma DM ou um documento no Drive.",
    );
    expect(where.textContent).toBe("Escolha onde entrega");
    const list = await optionsOf(where);
    expect(within(list).queryByRole("option", { name: /^#/ })).toBeNull();
    expect(within(list).getByRole("option", { name: /^Minha DM com o agente/ })).toBeTruthy();
    expect(within(list).getByRole("option", { name: /^Um documento no Drive/ })).toBeTruthy();
  });

  test("Nova rotina: enquanto os canais do agente carregam, o campo fica carregando e desligado", async () => {
    await open((api) => {
      api.agents.channels = () => new Promise(() => {});
    });
    const dialog = await openCreate();
    const where = within(dialog).getByRole("combobox", { name: "Onde entrega" });
    expect(where.textContent).toContain("Carregando…");
    expect(where.getAttribute("data-disabled")).not.toBeNull();
  });

  test("Detalhes: canal válido fica e opções são só as do agente; canal fora do alcance mostra Indisponível", async () => {
    await open();
    let dialog = await openRoutine("Resumo da semana");
    let fields = within(dialog).getByRole("group", { name: /^Detalhes: / });
    let where = within(fields).getByRole("combobox", { name: "Onde entrega" });
    expect(where.textContent).toBe("#eng");
    let list = await optionsOf(where);
    expect(within(list).getByRole("option", { name: "#beta" })).toBeTruthy();
    expect(within(list).getByRole("option", { name: "#shared" })).toBeTruthy();
    expect(within(list).queryByRole("option", { name: "#alpha" })).toBeNull();
    expect(within(list).queryByRole("option", { name: "#no-post" })).toBeNull();
    await closeOptions();
    cleanup();

    await open(async (api) => {
      const listOnce = api.routines.list;
      api.routines.list = async (orgId) =>
        (await listOnce(orgId)).map((r) =>
          r.name === "Resumo da semana" ? { ...r, target: { type: "channel" as const, channelId: ALPHA } } : r,
        );
    });
    dialog = await openRoutine("Resumo da semana");
    fields = within(dialog).getByRole("group", { name: /^Detalhes: / });
    where = within(fields).getByRole("combobox", { name: "Onde entrega" });
    expect(where.textContent).toBe("Indisponível");
    expect(fields.textContent).toContain("Este destino não está mais disponível. Escolha outro.");
    list = await optionsOf(where);
    expect(within(list).getByRole("option", { name: "#beta" })).toBeTruthy();
    expect(within(list).queryByRole("option", { name: "#alpha" })).toBeNull();
  });

  test("Detalhes: trocar de agente limpa até canal compartilhado e salva agente e destino juntos", async () => {
    const { state } = await open();
    const dialog = await openRoutine("Resumo da semana");
    const fields = within(dialog).getByRole("group", { name: /^Detalhes: / });
    await pick(within(fields).getByRole("combobox", { name: "Quem faz" }), /^Ada/);
    await settle(5);
    const where = within(fields).getByRole("combobox", { name: "Onde entrega" });
    expect(where.textContent).toBe("Escolha onde entrega");
    expect(state.calls.some((c) => c.method === "routines.update")).toBe(false);

    const list = await optionsOf(where);
    expect(within(list).getByRole("option", { name: "#alpha" })).toBeTruthy();
    expect(within(list).queryByRole("option", { name: "#beta" })).toBeNull();
    await closeOptions();

    await pick(where, "#shared");
    await settle(8);
    const updates = state.calls.filter((c) => c.method === "routines.update");
    expect(updates).toHaveLength(1);
    expect(updates[0]?.args[1]).toEqual({ agentId: ADA_ID, target: { type: "channel", channelId: SHARED } });
    expect(where.textContent).toBe("#shared");
  });

  test("Detalhes: destino que não é canal continua ao trocar de agente", async () => {
    const { state } = await open(async (api) => {
      const listOnce = api.routines.list;
      api.routines.list = async (orgId) =>
        (await listOnce(orgId)).map((r) =>
          r.name === "Resumo da semana" ? { ...r, target: { type: "dm" as const } } : r,
        );
    });
    const dialog = await openRoutine("Resumo da semana");
    const fields = within(dialog).getByRole("group", { name: /^Detalhes: / });
    const where = within(fields).getByRole("combobox", { name: "Onde entrega" });
    expect(where.textContent).toBe("Minha DM com o agente");
    await pick(within(fields).getByRole("combobox", { name: "Quem faz" }), /^Ada/);
    await settle(8);
    expect(state.calls.filter((c) => c.method === "routines.update").map((c) => c.args[1])).toEqual([
      { agentId: ADA_ID },
    ]);
    expect(where.textContent).toBe("Minha DM com o agente");
  });
});
