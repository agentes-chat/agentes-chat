import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, MY_DOT_ID, ORG_ID, seedState, withPersonalAgents } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

test("personal agent settings show private delivery independently of execution", async () => {
  const api = createFakeApi(withPersonalAgents(seedState()));
  await renderApp(`/org/${ORG_ID}/agents/${MY_DOT_ID}?tab=settings`, { api });
  await settle(10);
  const editor = document.querySelector("#agp-sec-sharing");
  expect(editor).not.toBeNull();
  expect(editor?.textContent).toMatch(/Compartilhamento de dados|Data sharing|Compartir datos/);
});

test("Inbox previews preserve raw text and cancel by decision id without resending the body", async () => {
  const api = createFakeApi(withPersonalAgents(seedState()));
  const calls: string[][] = [];
  const content = "**preview**\n<secret>";
  api.dataSharing.pending = async () =>
    calls.length
      ? []
      : [
          {
            id: "p1",
            agentId: MY_DOT_ID,
            channelId: "c",
            channelName: "design",
            threadId: null,
            content,
            audience: ["A", "B"],
            expiresAt: new Date(Date.now() + 300000).toISOString(),
          },
        ];
  api.dataSharing.decide = async (...args) => {
    calls.push(args);
    return { status: "cancelled" };
  };
  await renderApp(`/org/${ORG_ID}/notifications`, { api });
  await settle(10);
  expect(document.querySelector(".sharing-previews pre")?.textContent).toBe(content);
  const button = document.querySelectorAll(".sharing-previews button")[2];
  if (!button) throw new Error("Missing cancel action");
  await act(async () => {
    fireEvent.click(button);
  });
  await settle(8);
  expect(calls).toEqual([[ORG_ID, "p1", "cancel"]]);
  expect(document.querySelector(".sharing-previews")).toBeNull();
});
