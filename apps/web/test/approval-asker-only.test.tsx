import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** A public link to a file, asked of the person whose message the agent answers: only they may decide it. */
function askedOfJoao(canDecide = false) {
  const state = seedState();
  const [merge] = state.approvals;
  if (!merge) throw new Error("no approval");
  state.approvals.splice(0, 1, {
    ...merge,
    tool: "request_public_link",
    scope: "drive:write",
    title: "Create a public link to a Drive file",
    detail: "",
    connector: null,
    params: {
      file_id: "0c7d9f4e-1111-4a5b-9c3d-000000000001",
      minutes: 90,
      snapshot: { name: "apresentacao.mp4", count: 1, digest: "d", replaces: false, minutes: 90 },
    },
    why: "O cliente pediu para baixar a apresentação.",
    canDecide,
    approvers: { label: "João", requestedByUserId: "u-joao", requesterDecides: true, askerOnly: true },
  });
  return state;
}

describe("an approval only its asker decides", () => {
  test("someone else reads why and asks the agent, in its thread, to ask them instead", async () => {
    const state = askedOfJoao();
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    await act(async () => r.sockets.last().open());
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    expect(card.textContent).toContain("Só João pode decidir: o agente usa o acesso de quem pediu");
    expect(within(card).queryByRole("button", { name: /Aprovar/ })).toBeNull();
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Pedir para mim" })));
    await settle(2);
    const post = state.calls.find((c) => c.method === "chat.post")?.args[2] as { body: string };
    expect(post.body).toStartWith("@ada pede para mim decidir “");
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  });

  test("the asker decides it as any request", async () => {
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(askedOfJoao(true)) });
    await settle(4);
    await act(async () => r.sockets.last().open());
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    expect(within(card).queryByRole("button", { name: "Pedir para mim" })).toBeNull();
    expect(card.textContent).not.toContain("Só João pode decidir");
  });
});
