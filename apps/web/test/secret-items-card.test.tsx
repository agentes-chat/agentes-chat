import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { SecretRequest, SecretRequestItem, SecretRequestSaved } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

const item = (over: Partial<SecretRequestItem> & Pick<SecretRequestItem, "name" | "kind">): SecretRequestItem => ({
  label: null,
  site: null,
  username: null,
  purpose: "Para a API",
  help: null,
  state: null,
  ...over,
});

/** An agent's request for several logins and keys, in #eng, asked of `requestedForUserId`. */
async function withItems(
  requestedForUserId: string,
  saved: SecretRequestSaved[] = [],
  over: Partial<SecretRequest> = {},
) {
  const state = seedState();
  const secretRequest: SecretRequest = {
    id: "00000000-0000-4000-8000-0000000000e2",
    agentId: ADA_ID,
    channelId: ENG_ID,
    threadId: null,
    messageId: "msg-items",
    requestedForUserId,
    name: "ACME_LOGIN,HOSTCO_LOGIN,CLOUDY_APP_KEY,CLOUDY_APP_SECRET",
    label: "Acessos para mover os servidores",
    purpose: "Para mover os servidores",
    target: { kind: "env" },
    machineId: null,
    publicKey: "",
    status: "pending",
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    deliveredAt: null,
    removed: false,
    items: [
      // Already shared with Ada in the Vault: the card leaves it out.
      item({ name: "ACME_LOGIN", kind: "login", site: "https://acme.example", state: "shared" }),
      item({ name: "HOSTCO_LOGIN", kind: "login", label: "Painel da Hostco", site: "https://hostco.example" }),
      item({ name: "CLOUDY_APP_KEY", kind: "key", help: "https://cloudy.example/createApp" }),
      item({ name: "CLOUDY_APP_SECRET", kind: "key" }),
    ],
    ...over,
  };
  state.messages.push({
    id: "msg-items",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Ada pediu chaves",
    mentionedAgentIds: [],
    agentRunId: "r-items",
    meta: { secretRequestId: secretRequest.id, secretRequest },
    createdAt: new Date().toISOString(),
  });
  const api = createFakeApi(state);
  // Asked again for what was refused, nothing else in the Vault answers it.
  api.secrets.saved = async (_orgId, requestId) => (requestId === secretRequest.id ? saved : []);
  // Sharing a saved one answers its item, as the server does.
  api.secrets.share = async (orgId, requestId, itemIds) => {
    state.calls.push({ method: "secrets.share", args: [orgId, requestId, itemIds] });
    for (const { id, index = -1 } of saved) {
      const answered = secretRequest.items?.[index];
      if (answered && itemIds.includes(id)) answered.state = "saved";
    }
    if (secretRequest.items?.every((i) => i.state))
      Object.assign(secretRequest, {
        status: "delivered",
        trial: "testing",
        deliveredAt: new Date().toISOString(),
      });
    return structuredClone(secretRequest);
  };
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(5);
  await act(async () => r.sockets.last().open());
  await settle(2);
  /** The server's word on it, as its event brings it. */
  const hear = (request: SecretRequest) =>
    act(async () =>
      r.sockets.last().push({
        type: "event",
        channelId: ENG_ID,
        event: {
          type: "secret.updated",
          channelId: ENG_ID,
          threadId: null,
          secretRequest: structuredClone(request),
        },
      }),
    );
  return { state, secretRequest, hear };
}

const card = () => screen().getByRole("group", { name: "Pedido de segredo de Ada" });
// What it asks: its title line, then under it which step and where.
const heading = () =>
  [".rq__top-words", ".rq__heading"].map((part) => card().querySelector(part)?.textContent ?? "").join(" ");

describe("a request for several logins and keys", () => {
  test("one card walks through them: one a step, Back, Skip, each kept as it is saved", async () => {
    const { state, secretRequest } = await withItems("u-walter");
    // The one the Vault already shares is left out: three steps.
    expect(heading()).toContain("Painel da Hostco");
    expect(heading()).toContain("1 de 3");
    expect(heading()).toContain("hostco.example");
    expect(card().textContent).not.toContain("HOSTCO_LOGIN");
    expect(card().textContent).toContain("Fica no seu Cofre para Ada usar.");
    await type(within(card()).getByLabelText("E-mail ou usuário"), "walter@hostco.example");
    const password = within(card()).getByLabelText("Painel da Hostco") as HTMLInputElement;
    expect(password.type).toBe("password");
    await type(password, "hostco-Pa55-word");
    await click(within(card()).getByRole("button", { name: "Salvar" }));
    await settle(3);
    const saved = state.calls.find((c) => c.method === "secrets.answerItem");
    expect(saved?.args).toEqual([
      ORG_ID,
      secretRequest.id,
      1,
      { value: "hostco-Pa55-word", username: "walter@hostco.example" },
    ]);

    // The next one, with where to get it.
    expect(heading()).toContain("Cloudy app key");
    expect(heading()).toContain("2 de 3");
    const help = within(card()).getByRole("link", { name: "Como conseguir em cloudy.example" }) as HTMLAnchorElement;
    expect(help.href).toBe("https://cloudy.example/createApp");
    expect(help.target).toBe("_blank");
    // Back shows the saved one as saved, with no field; Next returns.
    await click(within(card()).getByRole("button", { name: "Voltar" }));
    expect(heading()).toContain("1 de 3");
    expect(card().textContent).toContain("Ada pode usar.");
    expect(within(card()).queryByLabelText("Painel da Hostco")).toBeNull();
    await click(within(card()).getByRole("button", { name: "Próximo" }));
    expect(heading()).toContain("2 de 3");

    await click(within(card()).getByRole("button", { name: "Pular" }));
    await settle(3);
    expect(state.calls.filter((c) => c.method === "secrets.answerItem").at(-1)?.args).toEqual([
      ORG_ID,
      secretRequest.id,
      2,
      { skip: true },
    ]);
    expect(heading()).toContain("3 de 3");
    await type(within(card()).getByLabelText("Cloudy app secret"), "cloudy-secret-0123456789");
    await click(within(card()).getByRole("button", { name: "Salvar" }));
    await settle(3);

    // The last answer closes it: how many the Vault kept, and no value anywhere.
    const done = card();
    expect(done.classList.contains("rq--ended")).toBe(true);
    expect(done.querySelector(".rq__result-line")?.textContent).toContain("Ada pode usar 2 de 3");
    // Only its steps go on: each still says what was done with it.
    expect(
      within(done)
        .queryAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Voltar", "Próximo"]);
    await click(within(done).getByRole("button", { name: "Voltar" }));
    expect(heading()).toContain("2 de 3");
    expect(card().textContent).toContain("Pulado.");
    expect(done.textContent).not.toContain("cloudy-secret-0123456789");
    expect(done.textContent).not.toContain("hostco-Pa55-word");
  });

  test("what the person keeps in the Vault for a step is offered first: one press shares it and moves on", async () => {
    const { state, secretRequest } = await withItems("u-walter", [
      { id: "v-hostco", title: "hostco.example", username: "walter@hostco.example", team: true, index: 1 },
    ]);
    expect(card().textContent).toContain("Já está no Cofre do workspace. Compartilhar com Ada:");
    expect(within(card()).queryByLabelText("Painel da Hostco")).toBeNull();
    expect(within(card()).queryByRole("button", { name: "Salvar" })).toBeNull();
    await click(within(card()).getByRole("button", { name: "Digitar outro acesso" }));
    expect(within(card()).getByLabelText("Painel da Hostco")).not.toBeNull();
    await click(within(card()).getByRole("button", { name: /walter@hostco\.example/ }));
    await settle(3);
    expect(state.calls.find((c) => c.method === "secrets.share")?.args).toEqual([
      ORG_ID,
      secretRequest.id,
      ["v-hostco"],
    ]);
    expect(state.calls.some((c) => c.method === "secrets.answerItem")).toBe(false);
    // The next step has nothing saved: its field, and no offer.
    expect(heading()).toContain("2 de 3");
    expect(card().textContent).not.toContain("Já está no Cofre");
  });

  const kept = (id: string, index: number, title: string): SecretRequestSaved => ({
    id,
    title,
    username: null,
    team: false,
    index,
  });
  const three = [kept("v-1", 1, "Hostco"), kept("v-2", 2, "CLOUDY_KEY"), kept("v-3", 3, "CLOUDY_SECRET")];

  test("several saved are one press: whose Vault, who gets them, then being tested and how that went", async () => {
    const { state, secretRequest, hear } = await withItems("u-walter", three);
    expect(heading()).toContain("Acessos para mover os servidores");
    expect(card().textContent).toContain("Já está no seu Cofre. Compartilhar com Ada:");
    expect(card().textContent).not.toContain("1 de 3");
    expect(card().querySelector("input")).toBeNull();
    await click(within(card()).getByRole("button", { name: "Permitir" }));
    await settle(3);
    expect(state.calls.filter((c) => c.method === "secrets.share").map((c) => c.args)).toEqual([
      [ORG_ID, secretRequest.id, ["v-1", "v-2", "v-3"]],
    ]);
    // Answered, the same three stay marked, and it says it is being tested.
    const line = () => card().querySelector(".rq__result-line")?.textContent;
    expect(card().querySelectorAll("[data-chosen]")).toHaveLength(3);
    // Marked in full, not dimmed as a form that is off.
    expect(card().querySelectorAll("fieldset:disabled [data-chosen]")).toHaveLength(0);
    expect(line()).toContain("Testando…");
    await hear({ ...secretRequest, trial: "worked" });
    expect(line()).toContain("Funcionou");

    // One was refused: the request asked in its place opens its field on this very card.
    await hear({
      ...secretRequest,
      id: "00000000-0000-4000-8000-0000000000e9",
      status: "pending",
      trial: "refused",
      deliveredAt: null,
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      items: secretRequest.items?.map((i, at) => (at === 2 ? { ...i, state: null, trial: "refused" } : i)),
    });
    await settle(3);
    expect(heading()).toContain("2 de 3");
    expect(card().textContent).toContain("O que você enviou não funcionou. Envie outro.");
    expect(within(card()).getByLabelText("Cloudy app key")).not.toBeNull();
  });

  test("one left out of the press is asked for after it", async () => {
    const { state, secretRequest } = await withItems("u-walter", three);
    await click(within(card()).getByRole("button", { name: /CLOUDY_KEY/ }));
    await click(within(card()).getByRole("button", { name: "Permitir" }));
    await settle(3);
    expect(state.calls.find((c) => c.method === "secrets.share")?.args).toEqual([
      ORG_ID,
      secretRequest.id,
      ["v-1", "v-3"],
    ]);
    expect(heading()).toContain("Cloudy app key");
    expect(heading()).toContain("2 de 3");
  });

  test("out of time: Ask again, until a newer request takes its place", async () => {
    await withItems("u-walter", [], { status: "expired" });
    expect(within(card()).getByRole("button", { name: "Pedir de novo" })).not.toBeNull();
    cleanup();
    await withItems("u-walter", [], { status: "expired", supersededBy: "00000000-0000-4000-8000-0000000000e3" });
    expect(within(card()).queryByRole("button", { name: "Pedir de novo" })).toBeNull();
  });

  test("someone else sees who was asked, and no field", async () => {
    await withItems("u-joao");
    expect(card().textContent).toContain("Esperando João");
    expect(within(card()).queryByRole("textbox")).toBeNull();
    expect(card().querySelector("input")).toBeNull();
  });
});
