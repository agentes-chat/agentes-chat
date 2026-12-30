import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { applyStyles, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { NEW_CHANNEL_EVENT } from "@/components/sidebar-state";
import { island } from "@/lib/island";
import { appCss } from "./app-css";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, settle } from "./render";

afterEach(() => {
  cleanup();
  island.clear();
});

test("the island's open list ends above the window's foot and scrolls to its last item", async () => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await act(async () => {
    for (let i = 0; i < 12; i++)
      island.arrive(
        notification({
          id: `n-${i}`,
          kind: "agent_reply",
          actors: [{ type: "agent", id: ADA_ID }],
          source: { channelId: GENERAL_ID, messageId: `m-${i}` },
          latest: { text: `Resposta ${i}` },
        }),
      );
  });
  await settle(3);
  await act(async () => fireEvent.click(document.querySelector(".ni__pill") as HTMLElement));
  await settle(3);
  const items = [...document.querySelectorAll(".ni__item")];
  expect(items.length).toBeGreaterThan(1);
  const undo = applyStyles(await appCss("components/notice-island.css"));
  try {
    const list = items[0]?.parentElement as Element;
    expect(items.every((item) => item.parentElement === list)).toBe(true);
    // Of the window, so a short one still holds the whole list.
    expect(styleOf(list, "max-height")).toMatch(/\d[ds]?vh/);
    expect(["auto", "scroll"]).toContain(styleOf(list, "overflow-y"));
  } finally {
    undo();
  }
});

test("over anything open the notice is a card with no soft edge, on the page it keeps the edge and no card", async () => {
  const undo = applyStyles(await appCss("components/notice-island.css"));
  const look = () => {
    const ni = document.querySelector(".ni") as HTMLElement;
    const wrap = ni.parentElement as HTMLElement;
    return { edge: styleOf(wrap, "--ni-veil") !== "none", card: styleOf(ni, "background-color") };
  };
  const show = async (path: string) => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}${path}`, { api: createFakeApi(seedState()) });
    await settle(4);
    await act(async () =>
      island.arrive(
        notification({
          id: "n-reply",
          kind: "agent_reply",
          actors: [{ type: "agent", id: ADA_ID }],
          source: { channelId: GENERAL_ID, messageId: "m-1" },
          latest: { text: "Acho que vale testar antes." },
        }),
      ),
    );
    await settle(3);
  };
  try {
    await show("");
    const page = look();
    expect(page.edge).toBe(true);
    // It follows what is open: a dialog over the notice already there.
    await act(async () => window.dispatchEvent(new Event(NEW_CHANNEL_EVENT)));
    await settle(6);
    expect(document.querySelector(".ac-dialog")).toBeTruthy();
    const card = look();
    expect(card.edge).toBe(false);
    expect(card.card).not.toBe(page.card);
    cleanup();
    island.clear();
    for (const panel of [`?agent=${ADA_ID}`, "?thread=m-1"]) {
      await show(panel);
      expect(document.querySelector(".thread-panel")).toBeTruthy();
      expect(look()).toEqual(card);
      cleanup();
      island.clear();
    }
  } finally {
    undo();
  }
});
