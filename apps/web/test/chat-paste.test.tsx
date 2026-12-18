import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, createEvent, fireEvent, waitFor } from "@testing-library/react";
import { forgetFileDrafts } from "@/hooks/useFileDraft";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

let replies: string[] = [];
function claim(event: Event) {
  event.preventDefault();
  replies.push((event as CustomEvent<string>).detail);
}

async function open(path: string, allowed = true, platform = "linux") {
  replies = [];
  document.addEventListener("chat-paste", claim);
  Object.assign(window, { __agentesDesktop: { platform } });
  const state = seedState();
  const channel = state.channels.find((c) => c.id === ENG_ID);
  if (!allowed && channel) channel.can = { post: false, callAgents: true, manage: false };
  const app = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(10);
  if (path.startsWith("threads/")) await waitFor(() => expect(box(".thread-panel")).toBeTruthy());
  return { app, uploads: () => state.calls.filter((c) => c.method === "artifacts.upload") };
}

afterEach(() => {
  cleanup();
  forgetFileDrafts();
  document.removeEventListener("chat-paste", claim);
  Reflect.deleteProperty(window, "__agentesDesktop");
});

const box = (parent = "") => document.querySelector(`${parent} .ac-composer textarea`) as HTMLTextAreaElement;
async function paste(target: Element, text: Record<string, string> = {}, files: File[] = [], trusted = true) {
  const event = createEvent.paste(target, { clipboardData: { files, getData: (kind: string) => text[kind] ?? "" } });
  Object.defineProperty(event, "isTrusted", { value: trusted });
  await act(async () => fireEvent(target, event));
  return event.defaultPrevented;
}

async function reply(id: string) {
  await act(async () => {
    for (const detail of ["YWJj", '["shot.png","image/png"]', "eCx5", '["data.csv","text/csv"]', ""]) {
      document.dispatchEvent(new CustomEvent(id, { detail }));
    }
  });
  await settle(5);
}

test.each([`c/${ENG_ID}`, "dm/person/u-joao", "threads/m-1"])(
  "Linux paste in %s takes each file once",
  async (path) => {
    const { uploads } = await open(path);
    const target = box(path.startsWith("threads/") ? ".thread-panel" : "");
    expect(await paste(target)).toBe(true);
    expect(await paste(document.body, { "text/uri-list": "file:///sample.csv" })).toBe(true);
    expect(replies).toHaveLength(2);
    for (const id of replies) await reply(id);
    expect(target.closest(".ac-composer")?.textContent?.match(/data\.csv/g)).toHaveLength(2);
    expect(uploads().map((call) => call.args[1])).toEqual(["shot.png", "data.csv", "shot.png", "data.csv"]);
  },
);

test("only a trusted missing image reaches the fallback", async () => {
  const { uploads } = await open(`c/${ENG_ID}`);
  expect(await paste(box(), {}, [], false)).toBe(false);
  expect(await paste(box(), { "text/plain": "file:///sample.csv" })).toBe(false);
  expect(await paste(box(), { "text/plain": "a", "text/html": "<table></table>" })).toBe(false);
  expect(await paste(box(), {}, [new File(["abc"], "web.png")])).toBe(true);
  expect(replies).toHaveLength(0);
  expect(await paste(box(), { "text/html": "<img src='x'>" })).toBe(true);
  expect(replies).toHaveLength(1);
  expect(uploads()).toHaveLength(1);
});

test("a read-only history cannot request the clipboard", async () => {
  const { uploads } = await open(`c/${ENG_ID}`, false);
  expect(await paste(document.body)).toBe(false);
  expect(replies).toHaveLength(0);
  expect(uploads()).toHaveLength(0);
});

test("a late reply cannot upload into another conversation", async () => {
  const { app, uploads } = await open(`c/${ENG_ID}`);
  expect(await paste(box())).toBe(true);
  await act(async () => {
    await app.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: GENERAL_ID } });
  });
  await settle(8);
  await reply(replies[0] as string);
  expect(uploads()).toHaveLength(0);
});

test.each(["mac", "windows"])("the %s app keeps its browser paste path", async (platform) => {
  const { uploads } = await open(`c/${ENG_ID}`, true, platform);
  expect(await paste(box())).toBe(false);
  expect(await paste(document.body)).toBe(false);
  expect(await paste(box(), {}, [new File(["abc"], "web.png")])).toBe(true);
  expect(replies).toHaveLength(0);
  expect(uploads()).toHaveLength(1);
});
