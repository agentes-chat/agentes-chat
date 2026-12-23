import { describe, expect, test } from "bun:test";
import type { SecretRequest } from "@agenteschat/client";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { withChatPrefs } from "../../../web/test/fake-api";
import { message, openChat, pass } from "../chat";
import { chatList } from "../native";
import { ADA_ID, ENG_ID, field, press, seedState, type } from "../render";

/** Ada asks me for a secret in this message of #eng. */
const asks = (id: string, label: string) =>
  message({
    id,
    author: { type: "agent", id: ADA_ID },
    meta: {
      secretRequest: {
        id: `s-${id}`,
        agentId: ADA_ID,
        channelId: ENG_ID,
        threadId: null,
        messageId: id,
        requestedForUserId: "u-walter",
        name: label.toUpperCase(),
        label,
        purpose: "to publish the site",
        target: { kind: "env" },
        machineId: null,
        publicKey: "k",
        status: "pending",
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        deliveredAt: null,
        removed: false,
      } as unknown as SecretRequest,
    },
  });

describe("the requests over the field", () => {
  test("what I am writing in one stays there as an older one loads", async () => {
    const state = withChatPrefs(seedState(), { dockRequests: true });
    const older = asks("m-old", "Old key");
    const talk = Array.from({ length: 130 }, (_, i) => message({ body: `line ${i}` }));
    state.messages = [older, ...talk, asks("m-new", "New key")];
    await openChat({ state });
    await press(field("New key"));
    await type("New key", "correct horse");
    await act(async () => chatList.props.onStartReached());
    await pass();
    expect(field("New key").value).toBe("correct horse");
  });
});
