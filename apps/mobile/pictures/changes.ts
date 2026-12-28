import type { ApiClient } from "@agenteschat/client";
import { type FakeState, seedState } from "../../web/test/fake-api";
import { openThreads, withMessageChanges } from "../../web/test/fakes/message-changes";

/** #releases: a message of each kind that was edited or deleted, mine and others'. */
export const RELEASES_ID = "00000000-0000-4000-8000-0000000000c4";

export function messageChanges(state: FakeState) {
  const { messages, messageVersions } = withMessageChanges(seedState());
  state.channels.push({
    id: RELEASES_ID,
    name: "releases",
    topic: "What goes out, and when",
    visibility: "public",
    isMember: true,
    createdAt: messages[0]?.createdAt ?? "",
  });
  state.channelMembers[RELEASES_ID] = state.channelMembers[state.channels[0]?.id ?? ""] ?? [];
  state.messages.push(...messages.map((m) => ({ ...m, channelId: RELEASES_ID })));
  state.messageVersions = messageVersions ?? {};
}

export const messageChangesApi = (api: ApiClient) => void openThreads(api);
