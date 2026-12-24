import { afterEach, expect, mock, test } from "bun:test";
import { moveTo, openChat, toMe } from "../chat";
import { asked, ORG_ID, seedState } from "../render";

/** What the phone's tray shows, as the system lists it. */
let tray: { request: { identifier: string; content: { data: Record<string, string> } } }[] = [];
const notifications = await import("expo-notifications");
mock.module("expo-notifications", () => ({
  ...notifications,
  setNotificationCategoryAsync: async () => null,
  getPresentedNotificationsAsync: async () => tray,
  dismissNotificationAsync: async (id: string) => {
    tray = tray.filter((n) => n.request.identifier !== id);
  },
}));
const { PushProvider } = await import("../../src/providers/push");
const { noteLaunched } = await import("../../src/lib/after-launch");
const { useUserEvents } = await import("../../src/features/shared/userEvents");
const { forgetAccount, markSignedIn, placeKey, rememberAccount, serverUrl } = await import("../../src/lib/server");

function News() {
  useUserEvents();
  return null;
}
const over = (
  <PushProvider>
    <News />
  </PushProvider>
);

const ME = "u-walter";
const RING = "0192f1a0-7c3e-7a11-9b2c-3d4e5f607182";
const OPEN = "0192f1a0-7c3e-7a11-9b2c-3d4e5f607183";
const shown = (identifier: string, data: Record<string, string>) => ({
  request: { identifier, content: { data: { server: serverUrl(), user: ME, orgId: ORG_ID, ...data } } },
});
const left = () => tray.map((n) => n.request.identifier);

afterEach(() => {
  tray = [];
  forgetAccount(placeKey());
});

test("back in front, the phone takes down what was settled elsewhere, and only of this server and account", async () => {
  rememberAccount(placeKey(), { id: ME, name: "Walter", email: "walter@example.com" });
  markSignedIn("https://work.example.com");
  const state = { ...seedState(), stalePushIds: [RING] };
  noteLaunched();
  await openChat({ state, over });
  tray = [
    shown("ring", { kind: "call_incoming", notificationId: RING }),
    shown("open", { kind: "mention", notificationId: OPEN }),
    shown("work", { server: "https://work.example.com", notificationId: RING }),
    shown("theirs", { user: "u-other", notificationId: RING }),
    { request: { identifier: "local", content: { data: {} } } },
  ];
  await moveTo({ app: "background" });
  expect(asked(state, "push.stale")).toEqual([]);
  await moveTo({ app: "active" });
  expect(left()).toEqual(["open", "work", "theirs", "local"]);
  expect(asked(state, "push.stale")).toHaveLength(1);
});

test("a call answered on another device leaves the tray at once while the app is in front", async () => {
  const state = seedState();
  await openChat({ state, over });
  tray = [shown("ring", { kind: "call_incoming", notificationId: RING }), shown("open", { notificationId: OPEN })];
  await toMe({ type: "notification.removed", id: RING });
  expect(left()).toEqual(["open"]);
});
