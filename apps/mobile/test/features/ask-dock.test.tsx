import { describe, expect, test } from "bun:test";
import type { SecretRequest } from "@agenteschat/client";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { meAsAdmin, withChatPrefs } from "../../../web/test/fake-api";
import { above, drag, message, openChat, pass } from "../chat";
import { chatList, styleOf } from "../native";
import { ADA_ID, ENG_ID, field, on, press, seedState, toPress, type } from "../render";
import { approval } from "./fixtures";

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

  test("a card pulled down takes the edge of the next one with it: nothing stays where it stood", async () => {
    const state = withChatPrefs(seedState(), { dockRequests: true });
    state.messages = [asks("m-1", "First key"), asks("m-2", "Second key")];
    await openChat({ state });
    const pulled = (el: Element) => {
      let y = 0;
      for (const move of styleOf(el).transform ?? []) y += move.translateY ?? 0;
      return y;
    };
    await drag(on().getByText("First key"), 0, 30);
    const card = [...above(toPress("Fold the request"))].find((at) => pulled(at) > 0) as Element;
    const dock = [...(card.parentElement?.children ?? [])];
    expect(new Set(dock.map(pulled))).toEqual(new Set([pulled(card)]));
  });

  test("an administrator who reads a channel they aren't in decides in the message: no field stands there", async () => {
    const state = withChatPrefs(seedState(), { dockRequests: true });
    meAsAdmin(state);
    for (const channel of state.channels) channel.isMember = false;
    const messageId = "m-merge";
    state.approvals = [approval({ id: "merge", agentId: ADA_ID, channelId: ENG_ID, threadId: null, messageId })];
    state.messages = [message({ id: messageId, author: { type: "agent", id: ADA_ID }, meta: { approvalId: "merge" } })];
    await openChat({ state });
    await press("Approve");
    expect(state.approvals[0]?.status).toBe("approved");
  });
});
