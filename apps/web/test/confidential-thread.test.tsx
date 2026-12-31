import { afterEach, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";
import { told } from "./told";

// A confidential thread is for its own agent alone (ADR 0190): one asked about the page from the extension's panel is
// told nothing of it (ADR 0341), what isn't posted there yet included.

afterEach(() => {
  cleanup();
  setSystemTime();
});

function seeded() {
  const state = seedState();
  return { state, root: state.messages.find((m) => m.id === "m-1") as Message };
}

test("an open confidential thread: neither its messages nor the reply being written in it", async () => {
  const { state, root } = seeded();
  root.meta = { confidential: true };
  state.messages.push(
    { ...root, id: "t-1", threadId: "m-1", author: { type: "agent", id: ADA_ID }, body: "O salário novo é 9 mil" },
    { ...root, id: "m-open", body: "Almoço às 13h?", meta: {}, createdAt: NOW.toISOString() },
  );
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api: createFakeApi(state) });
  await settle(8);
  const thread = within(screen().getByRole("complementary", { name: "Thread" }));
  const box = thread.getByRole("combobox", { name: "Responder na thread" });
  await act(async () => fireEvent.change(box, { target: { value: "Com bônus, 11 mil" } }));
  await settle(2);
  expect(thread.getByText("O salário novo é 9 mil")).toBeTruthy();
  expect(told()).not.toMatch(/9 mil|11 mil/);
  expect(told()).toContain("Almoço às 13h?");
});

test("a thread that turns confidential on screen: nor what its run shows in the conversation, at work or failed", async () => {
  const start = new Date(2026, 10, 6, 20, 17, 0);
  setSystemTime(start);
  const { state, root } = seeded();
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(5);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  const run = { channelId: ENG_ID, threadId: null, runId: "r-live", agentId: ADA_ID };
  const ev = (event: Record<string, unknown>) =>
    act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { ...run, ...event } }));
  await ev({ type: "agent.run", status: "running", triggerMessageId: "m-1" });
  await ev({ type: "agent.step", tool: "Read", said: "Vou somar o bônus aos 9 mil" });
  // The words of a step take a few seconds of work to show.
  setSystemTime(new Date(start.getTime() + 26_000));
  await act(async () => new Promise((done) => setTimeout(done, 1100)));
  await settle(2);
  expect(told()).toMatch(/o login está devolvendo 401[\s\S]*9 mil/);
  const changedMessage = { ...root, meta: { confidential: true } };
  await ev({ type: "message.created", messageId: "m-1", changed: true, changedMessage });
  await settle(2);
  const shown = () => document.body.textContent;
  expect(shown()).toContain("Vou somar o bônus aos 9 mil");
  expect(told()).not.toMatch(/o login está devolvendo 401|9 mil/);
  await ev({ type: "agent.tool", tool: "payroll_ana", toolUseId: "u-1" });
  await ev({ type: "agent.tool", tool: null, toolUseId: "u-1" });
  await ev({ type: "run.finished", status: "failed", error: "x" });
  await settle(3);
  expect(shown()).toContain("payroll ana");
  expect(told()).not.toContain("payroll ana");
});
