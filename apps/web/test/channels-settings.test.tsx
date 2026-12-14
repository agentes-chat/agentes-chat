import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { withChannelOverview } from "./channels-fixture";
import { createFakeApi, ENG_ID, type FakeState, meWithRole, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** Settings › Channels (ADR 0309): every channel for who manages channels, with filters and each row's actions. */

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const section = () => within(document.querySelector(".settings__body") as HTMLElement);
const dialog = () => within(screen().getByRole("dialog"));
/** A row's ⋯ opens from the keyboard, as a person does (the menu ignores a bare click in the DOM). */
const menuOf = async (name: string) => {
  await act(async () =>
    fireEvent.keyDown(section().getByRole("button", { name: `Ações de #${name}` }), { key: "Enter" }),
  );
  await settle(4);
};
function seeded(edit?: (state: FakeState) => void) {
  const state = withChannelOverview(seedState());
  edit?.(state);
  return state;
}

async function open(state: FakeState) {
  const api = createFakeApi(state);
  const app = await renderApp(`/org/${ORG_ID}/settings/channels`, { api });
  await settle(8);
  return app;
}

describe("Configurações › Canais", () => {
  test("lists the active channels with their type, who is in them, their apps and last activity", async () => {
    await open(seeded());
    const body = document.querySelector(".settings__body")?.textContent ?? "";
    expect(body).toContain("#eng");
    expect(body).toContain("#general");
    expect(body).toContain("#ops");
    expect(body).toContain("Aplicativos: Monitor");
    expect(body).toContain("2 pessoas");
    // A private channel I'm not in: its name and settings, nothing of its inside.
    expect(body).toContain("#board");
    expect(body).toContain("Privado, você não está nele");
    // Archived ones are one choice away.
    expect(body).not.toContain("#old");
  });

  test("search and the filters narrow the list; an empty result offers to clear them", async () => {
    await open(seeded());
    await act(async () =>
      fireEvent.change(section().getByRole("searchbox", { name: "Buscar canais" }), {
        target: { value: "diretoria" },
      }),
    );
    await settle(2);
    let body = document.querySelector(".settings__body")?.textContent ?? "";
    expect(body).toContain("#board");
    expect(body).not.toContain("#eng");
    await act(async () =>
      fireEvent.change(section().getByRole("searchbox", { name: "Buscar canais" }), { target: { value: "zzz" } }),
    );
    await settle(2);
    expect(section().getByText("Nenhum canal encontrado")).toBeTruthy();
    await click(section().getByRole("button", { name: "Limpar filtros" }));
    body = document.querySelector(".settings__body")?.textContent ?? "";
    expect(body).toContain("#eng");
  });

  test("archiving asks first and goes through the channel's own route", async () => {
    const state = seeded();
    await open(state);
    await menuOf("eng");
    await click(screen().getByRole("menuitem", { name: "Arquivar canal" }));
    expect(screen().getByRole("dialog", { name: "Arquivar #eng?" })).toBeTruthy();
    await click(dialog().getByRole("button", { name: "Arquivar canal" }));
    expect(state.calls.some((c) => c.method === "chat.archive" && c.args[1] === ENG_ID)).toBe(true);
  });

  test("#general keeps its name and is never archived; a private channel I'm not in offers only its settings", async () => {
    await open(seeded());
    await menuOf("general");
    expect(screen().queryByRole("menuitem", { name: "Arquivar canal" })).toBeNull();
    await click(screen().getByRole("menuitem", { name: "Editar nome e descrição" }));
    expect((dialog().getByLabelText("Nome") as HTMLInputElement).disabled).toBe(true);
    await click(dialog().getByRole("button", { name: "Cancelar" }));
    await menuOf("board");
    expect(screen().queryByRole("menuitem", { name: "Abrir canal" })).toBeNull();
    expect(screen().queryByRole("menuitem", { name: "Gerenciar membros" })).toBeNull();
    expect(screen().getByRole("menuitem", { name: "Tornar público" })).toBeTruthy();
  });

  test("an alerts channel links to its rules; editing saves name and topic together", async () => {
    const state = seeded();
    await open(state);
    await menuOf("ops");
    expect(screen().getByRole("menuitem", { name: "Regras de alertas" })).toBeTruthy();
    await click(screen().getByRole("menuitem", { name: "Editar nome e descrição" }));
    await act(async () => fireEvent.change(dialog().getByLabelText("Nome"), { target: { value: "ops-alertas" } }));
    await click(dialog().getByRole("button", { name: "Salvar" }));
    expect(state.calls.some((c) => c.method === "chat.update" && c.args[1] === "c-ops")).toBe(true);
  });

  test("Novo canal opens the usual dialog; Gerenciar membros opens the channel at adding people", async () => {
    await open(seeded());
    // The settings page's own button, beside the sidebar's.
    const fresh = screen()
      .getAllByRole("button", { name: "Novo canal" })
      .find((b) => b.closest(".settings"));
    if (!fresh) throw new Error("no Novo canal on the settings page");
    await click(fresh);
    expect(screen().getByRole("dialog", { name: "Criar canal" })).toBeTruthy();
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(4);
    cleanup();
    const { router } = await open(seeded());
    await menuOf("eng");
    await click(screen().getByRole("menuitem", { name: "Gerenciar membros" }));
    await settle(10);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect(screen().getByRole("dialog")).toBeTruthy();
  });

  test("whoever doesn't manage channels never sees the section", async () => {
    const state = seeded((s) => meWithRole(s, ["post"]));
    await open(state);
    expect(document.querySelector(".settings__body")?.textContent ?? "").not.toContain("#board");
    expect(state.calls.some((c) => c.method === "chat.overview")).toBe(false);
    expect(screen().queryByRole("link", { name: /^Canais$/ })).toBeNull();
  });
});
