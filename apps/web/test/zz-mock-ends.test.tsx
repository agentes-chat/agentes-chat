import { test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { BrowserHandoff, Message } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  fakeAgentEmailOf,
  fakeMachinesOf,
  ORG_ID,
  seedState,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

const snap = () => {
  (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  cleanup();
};
const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const ask = (id: string, over: Partial<BrowserHandoff>): Message => {
  const h = {
    id,
    agentId: ADA_ID,
    runId: null,
    machineId: "machine-1",
    kind: "ask",
    instructions: "Sign in to the supplier's site",
    status: "expired",
    requestedForUserId: "u-walter",
    controllerUserId: null,
    note: null,
    expiresAt: null,
    createdAt: ago(60),
    resolvedAt: ago(30),
    ...over,
  } as BrowserHandoff;
  return {
    id,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: h.instructions,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: h.createdAt,
    meta: { browserHandoff: h, bodyCode: "browser_handoff", bodyParams: { instructions: h.instructions } },
  } as Message;
};
const eng = async (messages: Message[], more?: (api: ReturnType<typeof createFakeApi>) => void, state = seedState()) => {
  state.messages = messages;
  const api = createFakeApi(state);
  more?.(api);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  return { ...r, state };
};

test("ends-a", async () => {
  await eng([
    ask("a1", { instructions: "Entrar no site do fornecedor", status: "done", controllerUserId: "u-walter" }),
    ask("a2", { instructions: "Confirmar o pedido no site do fornecedor", status: "done", controllerUserId: "u-joao" }),
    ask("a3", { instructions: "Passar pela verificação do site", controllerUserId: "u-walter" }),
    ask("a4", { instructions: "Escolher o endereço de entrega", controllerUserId: "u-joao", resolvedAt: ago(60 * 26) }),
  ]);
  snap();
});
test("ends-b", async () => {
  await eng([
    ask("b1", { instructions: "Entrar no painel de anúncios" }),
    ask("b2", { instructions: "Aceitar os novos termos do site", status: "pending", expiresAt: ago(5), resolvedAt: null }),
    ask("b3", { instructions: "Abrir a planilha no computador", status: "failed", screen: "desktop", controllerUserId: "u-walter", note: "O site pediu um código que eu não tenho" }),
    ask("b4", { instructions: "Baixar o contrato", status: "cancelled" }),
    ask("b5", { instructions: "Entrar no portal", status: "withdrawn" }),
  ]);
  snap();
});
const noai = (): Message =>
  ({
    id: "m-noai",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "I can't answer yet: I have no AI connected.",
    mentionedAgentIds: [],
    agentRunId: "r-noai",
    meta: { bodyCode: "no_ai", noAi: { agentId: ADA_ID, forUserId: "u-walter", reason: "no_key", intent: "task" } },
    createdAt: ago(2),
  }) as Message;
const person = (): Message =>
  ({
    id: "m-q",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body: "Ada, quais fornecedores entregam na sexta?",
    mentionedAgentIds: [ADA_ID],
    agentRunId: null,
    createdAt: ago(3),
  }) as Message;
const ready = () =>
  seedState({ aiStatus: { any: true, agents: [ADA_ID, ATLAS_ID].map((agentId) => ({ agentId, state: "ready" })) } });
for (const answered of [false, true])
  test(`noai-${answered ? "answered" : "answering"}`, async () => {
    const { sockets } = await eng([person(), noai()], undefined, ready());
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Responder agora" })));
    await settle(6);
    if (answered) {
      const socket = sockets.last();
      await act(async () => socket.open());
      const message = { ...person(), id: "m-a", author: { type: "agent", id: ADA_ID }, body: "Três: o Mercado Sol, a Casa Lima e a Norte.", createdAt: new Date().toISOString() };
      await act(async () =>
        socket.push({ type: "event", channelId: ENG_ID, event: { type: "message.created", channelId: ENG_ID, threadId: null, messageId: "m-a", message } }),
      );
      await settle(6);
    }
    snap();
  });
for (const where of ["tab", "dialog", "overview"])
  test(`email-${where}`, async () => {
    const state = seedState();
    for (const org of state.me?.organizations ?? []) org.standing = { state: "hold", reason: "payment" };
    const api = createFakeApi(state);
    fakeMachinesOf.get(api)?.setSetup({ state: null });
    const mail = fakeAgentEmailOf.get(api);
    mail?.on(undefined, false);
    Object.assign(mail?.settings.get(ADA_ID) ?? {}, { state: "creating" });
    for (const agent of state.agents) if (agent.email) agent.email = { ...agent.email, state: "creating" };
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}${where === "overview" ? "" : "?tab=email"}`, { api });
    await settle(10);
    if (where === "dialog") {
      await act(async () => fireEvent.click(screen().getAllByRole("button", { name: /Configura.* e-mail/ })[0] as HTMLElement));
      await settle(8);
    }
    snap();
  });
test("outage", async () => {
  const names = ["Ada", "Atlas", "Iara", "Theo", "Nina", "Caio", "Lia", "Otto", "Vera", "Dora", "Rui"];
  await eng([person()], (api) =>
    fakeMachinesOf.get(api)?.setOutages({
      outages: [
        {
          machineId: "00000000-0000-4000-8000-0000000009aa",
          name: "MacBook Air",
          platform: "darwin",
          offlineSince: ago(12),
          agents: names.map((name, i) => ({
            agentId: i === 0 ? ADA_ID : i === 1 ? ATLAS_ID : `a-${name}`,
            name,
            brain: "claude_code",
            waiting: { routines: 1, conversations: 0 },
          })),
          waitingRuns: 3,
        },
      ],
      targets: [],
    } as never),
  );
  snap();
});
