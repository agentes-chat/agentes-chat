import { expect, setSystemTime, test } from "bun:test";
import { ATLAS_ID, ENG_ID, press, saved, seedState, settle, show, silent, words } from "../render";
import { approval, notification } from "./fixtures";

const { ActivityScreen } = await import("../../src/features/activity/ActivityScreen");
const { AgentsScreen } = await import("../../src/features/agents/AgentsScreen");
const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { DriveScreen } = await import("../../src/features/drive/DriveScreen");

/** A team where Atlas asks for my ok and João wrote to me, with the made-up files in its Drive. */
function team() {
  const state = seedState();
  const asks = { channelId: ENG_ID, approvalId: "waits" };
  state.approvals = [approval({ id: "waits", agentId: ATLAS_ID, channelId: ENG_ID, threadId: null })];
  state.notifications = [
    notification({ id: "n1", source: { channelId: ENG_ID }, actors: [{ type: "user", id: "u-joao" }] }),
    notification({
      id: "n2",
      kind: "approval",
      waiting: true,
      source: asks,
      actors: [{ type: "agent", id: ATLAS_ID }],
    }),
  ];
  return state;
}

const TABS = { Conversas: ChatsScreen, "the inbox": ActivityScreen, "the Drive": DriveScreen, Agentes: AgentsScreen };

for (const [name, Tab] of Object.entries(TABS))
  test(`${name} opens on what the phone kept, and the server's answer changes no word of it`, async () => {
    const state = team();
    // As in the app, whose tabs are all there once it is open.
    const { client } = await show(
      <>
        <ChatsScreen />
        <ActivityScreen />
        <DriveScreen />
        <AgentsScreen />
      </>,
      { state },
    );
    await saved(client);
    await show(<Tab />, { state });
    const answered = words();
    await show(<Tab />, { kept: true, server: silent });
    expect(words()).toBe(answered);
  });

test("a kept notice opened before the server answers doesn't hold back what came since", async () => {
  const state = team();
  await saved((await show(<ActivityScreen />, { state })).client);
  state.notifications?.push(notification({ id: "n3", latest: { text: "The invoice is ready" } }));
  setSystemTime(new Date(Date.now() + 60 * 60_000));
  try {
    let asked = 0;
    await show(<ActivityScreen />, {
      state,
      kept: true,
      server: (api) => {
        const list = api.notifications.list.bind(api.notifications);
        // The launch's own read of the inbox, still on its way when the finger lands on a row.
        api.notifications.list = (...of) => (asked++ ? list(...of) : new Promise(() => {}));
      },
    });
    expect(asked).toBe(1);
    await press(/^João mentioned you/);
    await settle();
    expect(words()).toContain("The invoice is ready");
  } finally {
    setSystemTime();
  }
});
