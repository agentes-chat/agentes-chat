import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AgentQuestion, ChannelEvent, Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { createStreamsStore } from "@/realtime/context";
import { ADA_ID, createFakeApi, ENG_ID, type FakeState, ORG_ID, seedState } from "./fake-api";
import { openThreads, withMessageChanges } from "./fakes/message-changes";
import { renderApp, screen, settle } from "./render";

// A GitHub token's shape, joined at run time: secret scanners read the literal one.
const KEY = ["ghp", "Fake0Fake1Fake2Fake3Fake4Fake5Fake6F"].join("_");

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const row = (id: string) => document.querySelector(`article[data-message-id="${id}"]`) as HTMLElement;
const box = () => screen().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const type = (value: string) => act(async () => fireEvent.change(box(), { target: { value } }));
const key = async (name: string) => {
  await act(async () => fireEvent.keyDown(box(), { key: name }));
  await settle(4);
};

async function open(change: (s: FakeState) => void = () => {}, threads: string[] = []) {
  const state = withMessageChanges(seedState());
  change(state);
  const api = createFakeApi(state);
  await openThreads(api, ["gone-root", "mine-gone", ...threads]);
  const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  const socket = app.sockets.last();
  await act(async () => socket.open());
  await act(async () => socket.push({ type: "subscribed", channelId: ENG_ID }));
  await settle(4);
  const hear = async (event: ChannelEvent) => {
    await act(async () => socket.push({ type: "event", channelId: ENG_ID, event }));
    await settle(4);
  };
  return { ...app, state, api, hear };
}
const calls = (state: FakeState, method: string) => state.calls.filter((c) => c.method === method);

async function menuOf(id: string) {
  await act(async () => fireEvent.contextMenu(row(id).querySelector(".ac-msg__text") as Element));
  await settle(2);
  return screen().getByRole("menu");
}
const names = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent ?? "");
const pick = async (id: string, name: string) => click(within(await menuOf(id)).getByRole("menuitem", { name }));

test("Edit and Delete show on a message of mine alone, Delete last", async () => {
  await open();
  const mine = names(await menuOf("mine"));
  expect(mine.slice(mine.indexOf("Responder"), mine.indexOf("Responder") + 2)).toEqual([
    "Responder",
    "Editar mensagem",
  ]);
  expect(mine.at(-1)).toBe("Apagar mensagem");
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  for (const id of ["theirs", "agent"]) {
    const other = names(await menuOf(id));
    expect(other).not.toContain("Editar mensagem");
    expect(other).not.toContain("Apagar mensagem");
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  }
});

test("where I may no longer write, only Delete stays", async () => {
  await open((s) => {
    for (const c of s.channels) if (c.id === ENG_ID) c.can = { ...c.can, post: false } as typeof c.can;
  });
  const menu = names(await menuOf("mine"));
  expect(menu).not.toContain("Editar mensagem");
  expect(menu).toContain("Apagar mensagem");
});

test("an archived thread takes neither", async () => {
  const state = withMessageChanges(seedState());
  state.messages.push({ ...(state.messages.find((m) => m.id === "agent") as Message), id: "reply", threadId: "mine" });
  const api = createFakeApi(state);
  await openThreads(api, ["mine"]);
  await api.threads.act(ORG_ID, "mine", "archive");
  await renderApp(`/org/${ORG_ID}/threads/mine`, { api });
  await waitFor(() => expect(row("mine")).toBeTruthy(), { timeout: 5000 });
  const archived = names(await menuOf("mine"));
  expect(archived).toContain("Copiar texto");
  expect(archived).not.toContain("Editar mensagem");
  expect(archived).not.toContain("Apagar mensagem");
});

test("editing happens in the message field, and what I was writing comes back after it", async () => {
  const { state } = await open();
  await type("metade de uma ideia");
  await pick("mine", "Editar mensagem");
  expect(box().value).toBe("I'll write the release notes this afternoon.");
  expect(document.activeElement).toBe(box());
  expect(screen().getByText("Editando mensagem")).toBeTruthy();
  expect(row("mine").querySelector(".ac-msg__edited")).toBeNull();
  await type("I'll write the release notes tomorrow.");
  await key("Enter");
  expect(calls(state, "chat.editMessage").map((c) => c.args.slice(1))).toEqual([
    ["mine", "I'll write the release notes tomorrow."],
  ]);
  expect(calls(state, "chat.post")).toHaveLength(0);
  expect(row("mine").textContent).toContain("release notes tomorrow");
  expect(within(row("mine")).getByRole("button", { name: "Editada" })).toBeTruthy();
  expect(screen().queryByText("Editando mensagem")).toBeNull();
  expect(box().value).toBe("metade de uma ideia");
});

test("Esc leaves the edit, unchanged words ask the server nothing, and a refusal keeps what I wrote", async () => {
  const { state, api } = await open();
  await type("rascunho");
  await pick("mine", "Editar mensagem");
  await type("outra coisa");
  await key("Escape");
  expect(box().value).toBe("rascunho");
  await pick("mine", "Editar mensagem");
  await key("Enter");
  expect(calls(state, "chat.editMessage")).toHaveLength(0);
  expect(box().value).toBe("rascunho");

  api.chat.editMessage = async () => {
    throw new Error("down");
  };
  await pick("mine", "Editar mensagem");
  await type("não pode sumir");
  await key("Enter");
  expect(box().value).toBe("não pode sumir");
  expect(box().disabled).toBe(false);
  expect(screen().getByText("Editando mensagem")).toBeTruthy();
});

test("an edit takes words alone: no recording is lost to it, and a pasted key asks before it is saved", async () => {
  const { state } = await open();
  const composer = document.querySelector(".ac-composer") as HTMLElement;
  composer.setAttribute("data-voice", "rec");
  expect(names(await menuOf("mine"))).not.toContain("Editar mensagem");
  composer.removeAttribute("data-voice");
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));

  await pick("mine", "Editar mensagem");
  await type(`use ${KEY}`);
  await key("Enter");
  expect(calls(state, "chat.editMessage")).toHaveLength(0);
  expect(screen().getByRole("dialog")).toBeTruthy();
});

test("deleting takes the message away with Undo in a toast; one with replies keeps its place, with no actions", async () => {
  const { state } = await open(
    (s) => {
      s.messages.push({ ...(s.messages.find((m) => m.id === "agent") as Message), id: "reply", threadId: "many" });
    },
    ["many"],
  );
  await pick("mine", "Apagar mensagem");
  expect(row("mine")).toBeNull();
  await click(screen().getByRole("button", { name: "Desfazer" }));
  expect(calls(state, "chat.restoreMessage")).toHaveLength(1);
  expect(row("mine").textContent).toContain("release notes this afternoon");

  await pick("many", "Apagar mensagem");
  expect(row("many").textContent).toContain("Mensagem apagada");
  expect(row("many").textContent).not.toContain("Thursday");
  expect(within(row("many")).queryByRole("toolbar")).toBeNull();
  expect(row("many").querySelector(".ac-msg__edited")).toBeNull();
  expect(row("many").querySelector(".thread-line")).toBeTruthy();
});

test("Edited opens every version, the newest first, each marked with what it changed", async () => {
  await open();
  await click(within(row("many")).getByRole("button", { name: "Editada" }));
  await settle(6);
  const dialog = screen().getByRole("dialog", { name: "Histórico de edições" });
  const versions = [...dialog.querySelectorAll("li")].filter((li) => li.querySelector("time"));
  expect(versions).toHaveLength(5);
  expect(dialog.querySelector(".ac-avatar")).toBeTruthy();
  expect(versions[0]?.querySelector("ins")?.textContent).toContain("at 10 AM");
  // A mention by the name it stands for, as the message shows it.
  expect(versions[0]?.textContent).toContain("@João");
  expect(versions[2]?.querySelector("del")?.textContent).toContain("Wednesday");
  expect(versions[4]?.querySelector("ins, del")).toBeNull();
  expect(versions[4]?.textContent).toContain("Original");
});

test("a long message's history opens on what changed, the whole text one click away", async () => {
  await open();
  await click(within(row("long")).getByRole("button", { name: "Editada" }));
  await settle(6);
  const first = screen().getByRole("dialog").querySelector("ol > li") as HTMLElement;
  expect(first.querySelector("ins")?.textContent).toContain("Tuesday");
  expect(first.textContent).not.toContain("Region 3");
  await click(within(first).getByRole("button", { name: /Ver mais/ }));
  expect(first.textContent).toContain("Region 3");
});

test("what others change shows at once: new words, a deleted message, and an answer on a question's card", async () => {
  const { hear, state } = await open();
  const theirs = state.messages.find((m) => m.id === "agent") as Message;
  await hear({
    type: "message.created",
    channelId: ENG_ID,
    messageId: "agent",
    changed: true,
    changedMessage: { ...theirs, body: "Noted, from the second region on." },
  });
  expect(row("agent").textContent).toContain("second region");
  await hear({ type: "message.deleted", channelId: ENG_ID, threadId: null, messageId: "theirs" });
  expect(row("theirs")).toBeNull();

  const store = createStreamsStore();
  const question: AgentQuestion = {
    id: "q-1",
    agentId: ADA_ID,
    channelId: ENG_ID,
    threadId: null,
    messageId: "m",
    text: "Which day?",
    choices: null,
  } as AgentQuestion;
  store.apply({
    type: "question.answered",
    channelId: ENG_ID,
    threadId: null,
    question: { ...question, answer: "Monday" },
  } as ChannelEvent);
  store.apply({
    type: "message.created",
    channelId: ENG_ID,
    messageId: "card",
    changed: true,
    changedMessage: { ...theirs, id: "card", meta: { question } },
  });
  expect(store.get().questions["q-1"]?.answer).toBeUndefined();
});
