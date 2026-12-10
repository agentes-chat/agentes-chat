import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { HandOffThread } from "../src/api/types";
import {
  exchangeSections,
  handOffClosedText,
  handOffName,
  handOffStateText,
  pairThread,
} from "../src/lib/hand-off-threads";

/** Hand-off threads in the apps (ADR 0095 addenda of 2026-12-09): their names, states and the whole conversation. */
const t = ((key: string, values?: Record<string, string>) =>
  values ? `${key}(${Object.values(values).join("|")})` : key) as unknown as TFunction;

const thread = (over: Partial<HandOffThread> = {}): HandOffThread => ({
  id: "t1",
  label: 1,
  title: "login por SSO",
  state: "open",
  closedByAgentId: null,
  closeReason: null,
  closedAt: null,
  ...over,
});

describe("hand-off threads in the apps", () => {
  test("a thread is named by its label and title, once", () => {
    expect(handOffName(thread())).toBe("#1 login por SSO");
    expect(handOffName(thread({ title: null }))).toBe("#1");
    expect(handOffName(thread({ title: "#1 login por SSO" }))).toBe("#1 login por SSO");
    expect(handOffName(thread({ title: "#10 SSO" }))).toBe("#1 #10 SSO");
    expect(handOffName(thread({ label: null }))).toBe("login por SSO");
    expect(handOffName(thread({ label: null, title: null }))).toBeNull();
  });

  test("a row names the thread all its questions went to, and none when they went to several", () => {
    expect(pairThread([{ thread: thread() }, { thread: thread() }])?.id).toBe("t1");
    expect(pairThread([{ thread: thread() }, { thread: thread({ id: "t2" }) }])).toBeNull();
    expect(pairThread([{ thread: thread() }, {}])).toBeNull();
    expect(pairThread([{ thread: null }])).toBeNull();
  });

  test("its state, and who closed it and why", () => {
    expect(handOffStateText(t, thread())).toBe("chat.handOffThread.open");
    expect(handOffStateText(t, thread({ state: "closed" }))).toBe("chat.handOffThread.closed");
    const nameOf = () => "Orquestrador";
    expect(handOffClosedText(t, thread(), nameOf)).toBeNull();
    // Closed by a person: the line says closed, no agent's words.
    expect(handOffClosedText(t, thread({ state: "closed" }), nameOf)).toBeNull();
    const closed = thread({ state: "closed", closedByAgentId: "a1" });
    expect(handOffClosedText(t, closed, nameOf)).toBe("chat.handOffThread.closedBy(Orquestrador)");
    expect(handOffClosedText(t, { ...closed, closeReason: "Fora da sprint." }, nameOf)).toBe(
      "chat.handOffThread.closedByWhy(Orquestrador|Fora da sprint.)",
    );
  });

  test("the whole conversation comes by thread, in the list's order, and as one part with no thread", () => {
    const m = (id: string) => ({ id });
    const list = [m("main1"), m("a1"), m("b1"), m("a2"), m("loose")];
    expect(exchangeSections(list, undefined)).toEqual([{ key: "all", thread: null, messages: list }]);
    expect(exchangeSections(list, [{ thread: null, messageIds: list.map((x) => x.id) }])).toHaveLength(1);
    const sections = exchangeSections(list, [
      { thread: null, messageIds: ["main1"] },
      { thread: thread({ id: "ta" }), messageIds: ["a1", "a2"] },
      { thread: thread({ id: "tb", label: 2 }), messageIds: ["b1"] },
    ]);
    expect(sections.map((s) => [s.thread?.id ?? null, s.messages.map((x) => x.id)])).toEqual([
      [null, ["main1", "loose"]],
      ["ta", ["a1", "a2"]],
      ["tb", ["b1"]],
    ]);
    // No main part among the groups: a message none names gets one of its own.
    const noMain = exchangeSections([m("a1"), m("x")], [{ thread: thread(), messageIds: ["a1"] }]);
    expect(noMain.map((s) => s.messages.map((x) => x.id))).toEqual([["a1"], ["x"]]);
  });
});

describe("a task manager search that is a chain's label", () => {
  test("'#1' is chain 1 alone, never #10; any other words search as before", async () => {
    const { chainOfQuery, inChain } = await import("../src/lib/task-manager");
    expect(chainOfQuery("#1")).toBe(1);
    expect(chainOfQuery(" #12 ")).toBe(12);
    expect(chainOfQuery("#1 login")).toBeNull();
    expect(chainOfQuery("login")).toBeNull();
    expect(inChain({ handOff: { label: 1 } }, 1)).toBe(true);
    expect(inChain({ handOff: { label: 10 } }, 1)).toBe(false);
    expect(inChain({ handOff: null }, 1)).toBe(false);
    expect(inChain({}, 1)).toBe(false);
  });
});
