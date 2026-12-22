import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, type FakeState, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const PICTURE = `/api/app/organizations/${ORG_ID}/custom-emoji/files/0123456789abcdef.gif`;
const withEmoji = (state = seedState()) => {
  state.customEmoji = [
    { id: "e1", name: "parrot", url: PICTURE, animated: true, aliasOf: null },
    { id: "e2", name: "yay", url: PICTURE, animated: true, aliasOf: "parrot" },
  ];
  return state;
};
const go = async (state: FakeState = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/settings/emoji`, { api: createFakeApi(state) });
  await settle(6);
  return { ...r, state };
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const section = () => within(document.querySelector(".settings__body") as HTMLElement);

describe("Configurações › Emojis personalizados (ADR 0329)", () => {
  test("a tab of Workspace beside GIFs and stickers; none yet: what to do first", async () => {
    await go();
    expect(section().getByRole("tab", { name: "Emojis personalizados" }).getAttribute("aria-selected")).toBe("true");
    expect(section().getByRole("tab", { name: "GIFs e figurinhas" })).toBeTruthy();
    expect(section().getByText("Nenhum emoji personalizado ainda")).toBeTruthy();
    expect(section().getByRole("button", { name: "Adicionar emoji" })).toBeTruthy();
    expect(section().getByRole("button", { name: "Importar um zip" })).toBeTruthy();
  });

  test("the grid: each emoji by its :name:, an alias says whose; search by name; delete says its aliases go", async () => {
    const { state } = await go(withEmoji());
    const pictures = [...document.querySelectorAll<HTMLImageElement>(".settings__body img.ac-custom-emoji")];
    expect(pictures.map((img) => img.getAttribute("alt"))).toEqual([":parrot:", ":yay:"]);
    expect(section().getByText("Apelido de :parrot:")).toBeTruthy();
    await act(async () =>
      fireEvent.change(section().getByRole("searchbox", { name: "Buscar emoji personalizado" }), {
        target: { value: "ya" },
      }),
    );
    await settle(2);
    expect(section().queryByText(":parrot:")).toBeNull();
    expect(section().getByText(":yay:")).toBeTruthy();
    await act(async () =>
      fireEvent.change(section().getByRole("searchbox", { name: "Buscar emoji personalizado" }), {
        target: { value: "" },
      }),
    );
    await settle(2);

    await click(section().getByRole("button", { name: "Excluir :parrot:" }));
    const dialog = within(screen().getByRole("dialog", { name: "Excluir :parrot:?" }));
    expect(dialog.getByText(/O apelido dele sai junto/)).toBeTruthy();
    await click(dialog.getByRole("button", { name: "Excluir :parrot:" }));
    expect(state.calls.findLast((c) => c.method === "customEmoji.remove")?.args).toEqual([ORG_ID, "e1"]);
  });

  test("members don't open it", async () => {
    const state = withEmoji();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await go(state);
    const nav = screen().getByRole("navigation", { name: "Seções das configurações" });
    expect(within(nav).queryByRole("link", { name: "Emojis personalizados" })).toBeNull();
    expect(section().queryByRole("button", { name: "Adicionar emoji" })).toBeNull();
  });
});
