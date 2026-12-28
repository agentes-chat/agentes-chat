import { type ApiClient, ApiError } from "@agenteschat/client";
import { ADA_ID, type FakeState } from "../../web/test/fake-api";
import { DESIGN_ID } from "./worlds";

/** What one conversation shows as a person writes in it, reads it back or answers a card. */
export function conversation(state: FakeState) {
  // A server that says this one also takes "Ask once" (`useTakesBlocks`).
  if (state.me) state.me.user.aiSharing = true;
  state.summary = {
    agentId: ADA_ID,
    text: "**While you were away**\n\n- The login fix is reviewed: tokens compare in seconds now.\n- João asked if it can ship today. Nobody answered yet.\n- The new cover has two versions, and the team prefers the blue one.\n\nWaiting for you: approve the deploy, or leave it for Monday.",
  };
}

/** #design has no key a summary can use: the sheet offers its agent instead. */
export function conversationApi(api: ApiClient) {
  const sumUp = api.chat.summary.bind(api.chat);
  api.chat.summary = (orgId, channelId, threadId) =>
    channelId === DESIGN_ID
      ? Promise.reject(new ApiError(409, "summary.no_model", "No key a summary can use", { agentId: ADA_ID }))
      : sumUp(orgId, channelId, threadId);
}
