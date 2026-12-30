import { expect, test } from "bun:test";
import type { Message, WorkspaceActionCard } from "@agenteschat/client";
import { styleOf } from "../native";
import { ATLAS_ID, ENG_ID, show, words } from "../render";

const { ASK_FACE } = await import("../../src/features/chat/asks");
const { SettingsProposals } = await import("../../src/features/right-hand/SettingsCard");

const keyAddress: WorkspaceActionCard = {
  kind: "workspace_action",
  forUserId: "u-walter",
  params: {
    action: "add_key_address",
    input: { itemId: "vi-key", address: "api.example.org" },
    words: { name: "ACME_API_KEY", known: "api.example.com", address: "api.example.org" },
    needs: "manage_credentials",
    why: "",
  },
  state: "pending",
  decidedByUserId: null,
  decidedAt: null,
};
const card = (icon?: string): WorkspaceActionCard => ({
  kind: "workspace_action",
  forUserId: "u-walter",
  params: {
    action: "department",
    input: { op: "create", name: "Support" },
    words: { name: "Support", variant: "create", ...(icon ? { color: "rose", icon } : {}) },
    needs: "manage_agents",
    why: "",
  },
  state: "pending",
  decidedByUserId: null,
  decidedAt: null,
});
const message = (actionCard: WorkspaceActionCard): Message => ({
  id: "m",
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ATLAS_ID },
  body: "",
  agentRunId: null,
  mentionedAgentIds: [],
  meta: { actionCard },
  createdAt: new Date().toISOString(),
});
/** Drawings leave no trace here but their boxes: a mark's is the card's face column, square. */
const marks = () =>
  [...document.querySelectorAll("*")].filter((el) => {
    const { width, height } = styleOf(el);
    return width === ASK_FACE && height === ASK_FACE;
  }).length;

test("a proposed department's card draws the mark chosen for it, and the plain icon without one", async () => {
  await show(<SettingsProposals message={message(card("message"))} />);
  expect(words()).toContain("Support");
  const withMark = marks();
  await show(<SettingsProposals message={message(card())} />);
  expect(words()).toContain("Support");
  expect(marks()).toBe(withMark - 1);
});

test("a key's new address says the change once, and that the key wasn't sent", async () => {
  await show(<SettingsProposals message={message(keyAddress)} />);
  expect(words().match(/api\.example\.org/g)).toHaveLength(1);
  expect(words()).toContain("The key wasn't sent there. Apply only if you know this address.");
});
