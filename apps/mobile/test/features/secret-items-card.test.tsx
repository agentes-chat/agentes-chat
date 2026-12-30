import { expect, test } from "bun:test";
import type { SecretRequest, SecretRequestItem } from "@agenteschat/client";
import { live, message, openChat } from "../chat";
import { ADA_ID, asked, controls, ENG_ID, GENERAL_ID, press, seedState, show, until, words } from "../render";

const { SecretCard } = await import("../../src/features/chat/SecretCard");
const { SecretItemsCard } = await import("../../src/features/chat/SecretItemsCard");

const key = (name: string): SecretRequestItem => ({
  name,
  kind: "key",
  label: name,
  site: null,
  username: null,
  purpose: `For ${name}`,
  help: null,
  state: null,
});

const REQUEST: SecretRequest = {
  id: "s1",
  agentId: ADA_ID,
  channelId: GENERAL_ID,
  threadId: null,
  messageId: "m1",
  requestedForUserId: "u-walter",
  name: "keys",
  purpose: "To publish",
  target: { kind: "env" },
  machineId: null,
  publicKey: null,
  status: "pending",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  deliveredAt: null,
  removed: false,
};
const ITEMS = [{ ...key("First key"), state: "skipped" as const }, key("Second key")];

test("a card that asks for several keys has the web's actions in the web's order", async () => {
  await show(<SecretItemsCard request={{ ...REQUEST, items: ITEMS }} />);
  await until(() => expect(words()).toContain("2 of 2"));
  expect(controls().filter((c) => c !== "Second key")).toEqual(["Save", "Skip", "Back", "Stop here"]);
  await press("Back");
  expect(words()).toContain("1 of 2");
  expect(controls()).toEqual(["Next", "Stop here"]);
});

test("one that ran out of time is asked again, once, by who it was for and only while no newer one took its place", async () => {
  const over: SecretRequest = { ...REQUEST, status: "expired", expiresAt: "2026-10-01T00:00:00Z" };
  for (const Card of [SecretCard, SecretItemsCard]) {
    const { state } = await show(<Card request={{ ...over, ...(Card === SecretItemsCard ? { items: ITEMS } : {}) }} />);
    await press("Ask again");
    await until(() => expect(asked(state, "chat.post")).toHaveLength(1));
    expect(JSON.stringify(asked(state, "chat.post"))).toContain("expired before I answered. Ask me for it again.");
    expect(controls()).not.toContain("Ask again");
  }
  for (const not of [{ requestedForUserId: "u-joao" }, { supersededBy: "s2" }, { status: "declined" as const }]) {
    await show(<SecretCard request={{ ...over, ...not }} />);
    expect(controls()).not.toContain("Ask again");
    await show(<SecretItemsCard request={{ ...over, ...not, items: ITEMS }} />);
    expect(controls()).not.toContain("Ask again");
  }
});

test("several saved are one press that shares them all: the same rows stay marked while it is tested and after", async () => {
  const items = [key("First key"), key("Second key")];
  const request: SecretRequest = { ...REQUEST, channelId: ENG_ID, items };
  const given: SecretRequest = {
    ...request,
    items: items.map((item) => ({ ...item, state: "saved" as const })),
    status: "delivered",
    trial: "testing",
    deliveredAt: new Date().toISOString(),
  };
  const state = seedState();
  state.messages = [
    message({ id: "m1", author: { type: "agent", id: ADA_ID }, meta: { secretRequest: request as never } }),
  ];
  await openChat({
    state,
    server: (api) => {
      api.secrets.saved = async () =>
        items.map((_, index) => ({ id: `v${index}`, title: `SAVED_${index}`, username: null, team: false, index }));
      api.secrets.share = async (...args) => {
        state.calls.push({ method: "secrets.share", args });
        return given;
      };
    },
  });
  await until(() => expect(words()).toContain("Already in your Vault. Share it with Ada:"));
  expect(words()).not.toContain("1 of 2");
  const rows = () => controls().filter((name) => /SAVED|First|Second|Allow|Not now|Next|Back/.test(name));
  expect(rows()).toEqual(["SAVED_0. First key", "SAVED_1. Second key", "Allow", "Not now"]);
  await press("Allow");
  await until(() => expect(words()).toContain("Testing…"));
  expect(asked(state, "secrets.share").map((args) => args[2])).toEqual([["v0", "v1"]]);
  // In its message, whose own word of it has changed by now: still what was picked, not one of its steps.
  const picked = ["SAVED_0. First key (off)", "SAVED_1. Second key (off)"];
  expect(rows()).toEqual(picked);
  await live(ENG_ID, {
    type: "secret.updated",
    channelId: ENG_ID,
    threadId: null,
    secretRequest: { ...given, trial: "worked" },
  } as never);
  await until(() => expect(words()).toContain("It worked"));
  expect(rows()).toEqual(picked);
});

test("one that didn't work has its field open again, and says so", async () => {
  await show(<SecretCard request={{ ...REQUEST, publicKey: "pk", trial: "refused" }} />);
  expect(words()).toContain("What you sent didn't work. Send another one.");
  expect(controls()).toContain("Send");
  const again = [
    { ...key("First key"), state: "saved" as const },
    { ...key("Second key"), trial: "refused" as const },
  ];
  await show(<SecretItemsCard request={{ ...REQUEST, trial: "refused", items: again }} />);
  expect(words()).toContain("2 of 2");
  expect(words()).toContain("What you sent didn't work. Send another one.");
});
