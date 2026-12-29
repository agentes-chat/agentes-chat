import { expect, test } from "bun:test";
import { asked, ORG_ID, press, seedState, show, words } from "../render";

const { NotificationsPage } = await import("../../src/features/me/PreferencePages");

/** Notificações: how much notifies in one choice, over each kind's own switch (ADR 0071 §8). */

test("a level is asked of the server whole, and a kind changed after it reads as my own mix", async () => {
  const state = seedState();
  await show(<NotificationsPage />, { state });
  await press("Only people");
  expect(asked(state, "notifications.setPrefLevel").at(-1)).toEqual([ORG_ID, "people"]);
  expect(words()).not.toContain("Your own mix, with the choices below");
  await press("What routines deliver");
  expect(asked(state, "notifications.setPref").at(-1)).toEqual([ORG_ID, "routineReports", true]);
  expect(words()).toContain("Your own mix, with the choices below");
});

test("on a server from before the split, its switches say all they hold and no level is offered", async () => {
  await show(<NotificationsPage />, {
    state: seedState(),
    server: (api) => {
      api.notifications.prefs = async () => ({
        categories: [
          { id: "mentions", on: true },
          { id: "agentMentions", on: true },
        ],
        phones: 0,
      });
    },
  });
  expect(words()).toContain("Mentions and direct messages");
  expect(words()).not.toContain("Only people");
});
