import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { JevKey, JevProvider } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, type FakeState, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** Jev is called on the provider, so the key's own card shows no key and says which one it is. */
const KEY: JevKey = {
  source: "provider",
  via: "systemone",
  hint: null,
  state: "ok",
  month: { decisions: 0, costUsd: 0 },
};

const laya = (over: Partial<JevProvider> = {}): JevProvider => ({
  name: "Laya (local)",
  baseUrl: "http://127.0.0.1:8000",
  model: "multilingual",
  hasKey: false,
  keyHint: null,
  active: true,
  ...over,
});

const litellm = (over: Partial<JevProvider> = {}): JevProvider =>
  laya({ name: "LiteLLM", baseUrl: "https://decision.example.com", model: "typed-decisions", active: false, ...over });

const go = async (patch: Partial<FakeState> = {}) => {
  const state = seedState({ jev: KEY, jevProviders: [laya()], ...patch });
  const r = await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
  await settle(6);
  return { ...r, state };
};
const card = () => screen().getByRole("region", { name: "Um modelo de decisão seu" });
const keyCard = () => screen().getByRole("region", { name: "Jev" });
const row = (name: string) => within(card()).getByText(name).closest(".ac-list__row") as HTMLElement;
const click = async (el: Element, rounds = 4) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const calls = (state: FakeState, method: string) => state.calls.filter((c) => c.method === method).map((c) => c.args);
// The address's hint carries the same word as its label, so the field is picked by its input.
const field = (label: string) => screen().getByLabelText(label, { selector: "input" }) as HTMLInputElement;

describe("Jev on a provider of its own (ADR 0295)", () => {
  test("nobody but the server's owner sees it", async () => {
    await go({ jevProviders: null });
    expect(screen().queryByRole("region", { name: "Um modelo de decisão seu" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/Laya|v1\/systemone/);
  });

  test("in use: its address, its model and the chip; the key's own card says where Jev is called", async () => {
    await go();
    expect(card().textContent).toContain("Em uso");
    const row = within(card()).getByText("Laya (local)").closest(".ac-list__row") as HTMLElement;
    expect(row.textContent).toContain("http://127.0.0.1:8000");
    expect(row.textContent).toContain("multilingual");
    // The one in use offers no swap; every one offers a check, an edit and a removal.
    expect(within(row).queryByRole("button", { name: "Usar este" })).toBeNull();
    expect(within(row).getByRole("button", { name: "Verificar" })).toBeDefined();
    // The installation's own key is not what pays for Jev here, so it is not offered.
    expect(keyCard().textContent).toContain("O Jev é chamado no Laya (local), seu próprio servidor.");
    expect(within(keyCard()).queryByRole("button", { name: "Trocar a chave" })).toBeNull();
    expect(within(keyCard()).queryByRole("button", { name: "Apagar" })).toBeNull();
  });

  test("add: the fields say what's missing, an address that isn't one is refused, then it is saved", async () => {
    const { state } = await go();
    await click(within(card()).getByRole("button", { name: "Adicionar um provedor" }));
    const dialog = () => screen().getByRole("dialog", { name: "Adicionar um provedor" });
    expect(dialog().textContent).toContain("O endereço dele, o modelo que responde e, quando quer uma, a chave.");
    // Nothing is sent while a field is missing, and each one says what it wants.
    await click(within(dialog()).getByRole("button", { name: "Salvar" }));
    expect(calls(state, "system.saveJevProvider")).toEqual([]);
    expect(dialog().textContent).toContain("O nome não pode ficar vazio.");
    expect(dialog().textContent).toContain("O endereço não pode ficar vazio.");
    expect(dialog().textContent).toContain("O nome do modelo não pode ficar vazio.");
    await type(field("Endereço"), "127.0.0.1:8000");
    expect(dialog().textContent).toContain("O endereço precisa começar com http:// ou https://.");

    await type(field("Nome"), "  LiteLLM  ");
    await type(field("Endereço"), "  https://decision.example.com/  ");
    await type(field("Modelo"), "  typed-decisions  ");
    // The key is optional and never readable on the page.
    expect(field("Chave").type).toBe("password");
    expect(field("Chave").placeholder).toBe("A chave dele, se ele quiser uma");
    await type(field("Chave"), "  sk_live_9f2c  ");
    await click(within(dialog()).getByRole("button", { name: "Salvar" }), 6);
    expect(calls(state, "system.saveJevProvider")).toEqual([
      [
        {
          name: "LiteLLM",
          baseUrl: "https://decision.example.com/",
          model: "typed-decisions",
          apiKey: "sk_live_9f2c",
        },
      ],
    ]);
    expect(screen().queryByRole("dialog", { name: "Adicionar um provedor" })).toBeNull();
    // Saved, it is the one in use, and the key shows only its last 4.
    expect(within(row("LiteLLM")).queryByRole("button", { name: "Usar este" })).toBeNull();
    expect(card().textContent).toContain("Em uso");
    expect(row("LiteLLM").textContent).toContain("Termina em 9f2c");
    expect(document.body.innerHTML).not.toContain("sk_live_9f2c");
  });

  test("check, use and remove: the check's word sits on its row, Use this one swaps, Remove asks first", async () => {
    const { state } = await go({ jevProviders: [laya(), litellm({ hasKey: true, keyHint: "9f2c" })] });
    await click(within(row("LiteLLM")).getByRole("button", { name: "Verificar" }), 6);
    expect(calls(state, "system.checkJevProvider")).toEqual([["LiteLLM"]]);
    expect(row("LiteLLM").textContent).toContain("Responde");

    await click(within(row("LiteLLM")).getByRole("button", { name: "Usar este" }), 6);
    expect(calls(state, "system.activateJevProvider")).toEqual([["LiteLLM"]]);
    // The one in use is the one with no swap to offer, and Jev's card names it.
    expect(within(row("LiteLLM")).queryByRole("button", { name: "Usar este" })).toBeNull();
    expect(within(row("Laya (local)")).getByRole("button", { name: "Usar este" })).toBeDefined();
    expect(keyCard().textContent).toContain("O Jev é chamado no LiteLLM, seu próprio servidor.");

    await click(within(row("Laya (local)")).getByRole("button", { name: "Remover" }));
    const ask = screen().getByRole("dialog", { name: "Remover Laya (local)?" });
    expect(ask.textContent).toContain("O Jev passa a usar a API da própria TypeSafe.");
    expect(calls(state, "system.removeJevProvider")).toEqual([]);
    await click(within(ask).getByRole("button", { name: "Remover" }), 6);
    expect(calls(state, "system.removeJevProvider")).toEqual([["Laya (local)"]]);
    expect(within(card()).queryByText("Laya (local)")).toBeNull();
  });

  test("edit keeps the key it has: the field is left empty and nothing is sent for it", async () => {
    const { state } = await go({ jevProviders: [laya({ hasKey: true, keyHint: "9f2c" })] });
    await click(within(row("Laya (local)")).getByRole("button", { name: "Editar" }));
    const dialog = () => screen().getByRole("dialog", { name: "Editar Laya (local)" });
    expect(field("Nome").value).toBe("Laya (local)");
    expect(field("Chave").value).toBe("");
    expect(dialog().textContent).toContain("Deixe vazio para manter a chave que ele tem agora.");
    await type(field("Modelo"), "multilingual-v2");
    await click(within(dialog()).getByRole("button", { name: "Salvar" }), 6);
    // No key written: the one it has is kept, so none is sent.
    expect(calls(state, "system.saveJevProvider")).toEqual([
      [{ name: "Laya (local)", baseUrl: "http://127.0.0.1:8000", model: "multilingual-v2" }],
    ]);
  });

  test("a key taken away: the button says so, and saving sends an empty one", async () => {
    const { state } = await go({ jevProviders: [laya({ hasKey: true, keyHint: "9f2c" })] });
    await click(within(row("Laya (local)")).getByRole("button", { name: "Editar" }));
    const dialog = () => screen().getByRole("dialog", { name: "Editar Laya (local)" });
    await click(within(dialog()).getByRole("button", { name: "Remover a chave" }));
    expect(dialog().textContent).toContain("A chave é removida quando você salva.");
    await click(within(dialog()).getByRole("button", { name: "Salvar" }), 6);
    expect(calls(state, "system.saveJevProvider")).toEqual([
      [{ name: "Laya (local)", baseUrl: "http://127.0.0.1:8000", model: "multilingual", apiKey: "" }],
    ]);
  });
});
