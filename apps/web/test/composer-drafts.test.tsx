import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, ApiError } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { objectUrls } from "@/lib/object-urls";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// What I type and don't send stays in this browser: switching conversations or reloading keeps it.

const BOOK = "agentes.drafts.u-walter";

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const box = (name: string) => screen().getByRole("combobox", { name }) as HTMLTextAreaElement;
const type = (el: HTMLTextAreaElement, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

test("a text left in a channel's composer is there again after a reload, and only in that channel", async () => {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
  await type(box("Mensagem para #eng"), "metade de uma ideia");
  await wait(500);
  expect(JSON.parse(localStorage.getItem(BOOK) ?? "{}")[`channel:${ENG_ID}`]?.text).toBe("metade de uma ideia");
  cleanup();

  // "Reload": the app starts again with the same browser storage.
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), reload: true });
  await settle(8);
  expect(box("Mensagem para #eng").value).toBe("metade de uma ideia");
  cleanup();

  await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state), reload: true });
  await settle(8);
  expect(box("Mensagem para #general").value).toBe("");
});

test("leaving the conversation right after typing still keeps the text", async () => {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), reload: true });
  await settle(8);
  await type(box("Mensagem para #eng"), "rápido");
  cleanup();
  expect(JSON.parse(localStorage.getItem(BOOK) ?? "{}")[`channel:${ENG_ID}`]?.text).toBe("rápido");
});

/** Picks files in the open conversation's composer, as its paper clip does. */
const attach = async (...files: File[]) => {
  const input = document.querySelector('.channel__composer input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => fireEvent.change(input));
  await settle(4);
};
const card = () => document.querySelector<HTMLElement>(".ac-composer__file");
const kept = () => JSON.parse(localStorage.getItem(BOOK) ?? "{}")[`channel:${ENG_ID}`];
/** The app started again with the same browser storage, and the same server. */
const reloaded = async (api: ApiClient, id = ENG_ID) => {
  cleanup();
  await renderApp(`/org/${ORG_ID}/c/${id}`, { api, reload: true });
  await settle(8);
};
const notes = () => new File(["oi"], "notas.txt", { type: "text/plain" });

test("a file attached and not sent is there again after a reload, with the text, and goes with the message", async () => {
  const realCreate = objectUrls.create;
  objectUrls.create = () => "blob:local-1";
  try {
    const state = seedState();
    const api = createFakeApi(state);
    await reloaded(api);
    await type(box("Mensagem para #eng"), "olha esse print");
    await attach(new File([new Uint8Array([137, 80, 78, 71])], "print.png", { type: "image/png" }));
    await reloaded(api);
    expect(box("Mensagem para #eng").value).toBe("olha esse print");
    expect(card()?.dataset.status).toBe("done");
    expect(card()?.textContent).toContain("print.png");
    expect(card()?.querySelector("img")?.getAttribute("src")).toBe("blob:local-1");
    // Already in the Drive: nothing is uploaded again.
    expect(state.calls.filter((c) => c.method === "artifacts.upload")).toHaveLength(1);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar" })));
    await settle(4);
    const post = state.calls.find((c) => c.method === "chat.post")?.args[2] as { attachments?: string[] };
    expect(post.attachments).toHaveLength(1);
    await wait(500);
    expect(localStorage.getItem(BOOK)).toBeNull();
  } finally {
    objectUrls.create = realCreate;
  }
});

test("a kept file stays in its conversation, and one removed leaves the draft", async () => {
  const api = createFakeApi(seedState());
  await reloaded(api);
  await attach(notes());
  const { files, at } = kept();
  expect(files).toMatchObject([{ name: "notas.txt", size: 2 }]);
  await reloaded(api, GENERAL_ID);
  expect(card()).toBeNull();
  await reloaded(api);
  // Opening the conversation makes its draft no younger.
  expect(kept().at).toBe(at);
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Remover notas.txt" })));
  expect(localStorage.getItem(BOOK)).toBeNull();
});

test("a kept file deleted or out of reach since doesn't come back, and leaves the draft", async () => {
  for (const status of [404, 403]) {
    localStorage.clear();
    const api = createFakeApi(seedState());
    await reloaded(api);
    await type(box("Mensagem para #eng"), "segue");
    await attach(notes());
    expect(kept().files).toHaveLength(1);
    api.artifacts.get = () => Promise.reject(new ApiError(status, "gone", "Gone"));
    await reloaded(api);
    expect(card()).toBeNull();
    expect(box("Mensagem para #eng").value).toBe("segue");
    expect(kept().files).toBeUndefined();
  }
});

test("a kept file the server couldn't answer for stays in the draft, and is asked again from its card", async () => {
  const api = createFakeApi(seedState());
  await reloaded(api);
  await attach(notes());
  const { get } = api.artifacts;
  api.artifacts.get = () => Promise.reject(new Error("offline"));
  await reloaded(api);
  expect(card()?.dataset.status).toBe("failed");
  expect(kept().files).toHaveLength(1);
  api.artifacts.get = get;
  await act(async () => fireEvent.click(within(card() as HTMLElement).getByRole("button", { name: "Tentar de novo" })));
  await settle(4);
  expect(card()?.dataset.status).toBe("done");
});

test("sending clears the saved text", async () => {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), reload: true });
  await settle(8);
  const el = box("Mensagem para #eng");
  await type(el, "vai agora");
  await wait(500);
  await act(async () => fireEvent.keyDown(el, { key: "Enter" }));
  await settle(4);
  expect(state.calls.some((c) => c.method === "chat.post")).toBe(true);
  await wait(500);
  expect(localStorage.getItem(BOOK)).toBeNull();
});
