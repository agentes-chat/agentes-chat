import { expect, test } from "bun:test";
import { actionsOf, asked, controls, pressAction, seedState, show } from "../render";

const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");

test("a silenced channel that calls for me is marked as read from its row", async () => {
  const state = seedState();
  const eng = state.channels.find((c) => c.name === "eng");
  if (!eng) throw new Error("no #eng in the seed");
  Object.assign(eng, { muted: true, unreadCount: 3, mentionCount: 1 });
  await show(<ChatsScreen />, { state });
  const row = controls().find((c) => c.startsWith("eng, ")) ?? "";
  expect(actionsOf(row)).toContain("Mark as read");
  await pressAction(row, "Mark as read");
  expect(asked(state, "dms.markRead")).toHaveLength(1);
});
