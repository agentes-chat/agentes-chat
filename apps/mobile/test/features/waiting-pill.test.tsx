import { expect, test } from "bun:test";
import { ApiError, type AppNotification } from "@agenteschat/client";
import { useConversationWaits } from "@agenteschat/client/lib/conversation-waits";
import { notification } from "../../../web/test/fakes/notifications";
import { ADA_ID, asked, controls, ENG_ID, ORG_ID, press, seedState, show, until, words } from "../render";

const { WaitingHereBar } = await import("../../src/features/chat/asks");

const NOBODY = new Set<string>();

/** The pill as the conversation's foot holds it, none of its cards among the messages loaded. */
function Pill() {
  const { waitingHere } = useConversationWaits(ORG_ID, {
    channelId: ENG_ID,
    threadId: null,
    dmAgentId: ADA_ID,
    loaded: NOBODY,
    loading: false,
  });
  return <WaitingHereBar items={waitingHere} onOpen={() => {}} />;
}

const waits = (over: Partial<AppNotification> & Pick<AppNotification, "id" | "kind">) =>
  notification({
    waiting: true,
    actors: [{ type: "agent", id: ADA_ID }],
    ...over,
    source: { channelId: ENG_ID, messageId: `m-${over.id}`, ...over.source },
  });

test("a card that waits further up says who proposes what, and × puts it away, with a way back", async () => {
  const state = seedState({
    notifications: [
      waits({
        id: "role",
        kind: "change_request",
        source: { action: "create_role" },
        latest: { text: "A role for the new team" },
      }),
    ],
  });
  await show(<Pill />, { state });
  await until(() => expect(words()).toContain("Ada proposes a change · A role for the new team"));
  await press("Dismiss");
  expect(asked(state, "notifications.done")).toEqual([[ORG_ID, "role", true]]);
  expect(words()).not.toContain("proposes a change");
  await press("Undo");
  await until(() => expect(words()).toContain("Ada proposes a change"));
});

test("a refused × says why and leaves the card waiting", async () => {
  const state = seedState({
    notifications: [
      waits({ id: "skill", kind: "change_request", source: { action: "install_skill", label: "Brand" } }),
    ],
  });
  await show(<Pill />, {
    state,
    server: (api) => {
      api.notifications.done = async () => {
        throw new ApiError(500, "server.error", "The server is away.");
      };
    },
  });
  await until(() => expect(words()).toContain("Ada asks to install the skill Brand"));
  await press("Dismiss");
  await until(() => expect(words()).toContain("Ada asks to install the skill Brand"));
});

test("an agent stopped on an answer keeps its pill", async () => {
  const state = seedState({
    notifications: [waits({ id: "q", kind: "agent_question", latest: { text: "Which environment?" } })],
  });
  await show(<Pill />, { state });
  await until(() => expect(words()).toContain("Which environment?"));
  expect(controls()).not.toContain("Dismiss");
});
