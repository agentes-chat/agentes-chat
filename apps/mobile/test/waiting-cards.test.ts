import { expect, test } from "bun:test";
import type { Approval } from "@agenteschat/client";
import { steadyCards, type WaitingOne, waitingOnes } from "../src/features/activity/waiting-cards";
import { approval, notification } from "./features/fixtures";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const LATER = "2026-12-21T12:00:00Z";
const byId = (list: Approval[]) => new Map(list.map((a) => [a.id, a]));
const asks = (id: string, approvalId: string) => notification({ id, kind: "approval", source: { approvalId } });
const keys = (list: readonly WaitingOne[]) => list.map((one) => one.key);

test("requests that share a card in the conversation are a card each, for those still mine to decide", () => {
  const known = [
    approval({ id: "merge", messageId: "m1", expiresAt: LATER }),
    approval({ id: "deploy", messageId: "m1", expiresAt: LATER }),
    approval({ id: "done", messageId: "m1", status: "approved", expiresAt: LATER }),
    approval({ id: "theirs", messageId: "m2", canDecide: false, expiresAt: LATER }),
    approval({ id: "late", messageId: "m3", expiresAt: "2026-12-20T11:59:00Z" }),
  ];
  const waiting = [asks("n1", "merge"), asks("n2", "theirs"), asks("n3", "late"), notification({ id: "n4" })];
  const cards = waitingOnes(waiting, byId(known), known.slice(0, 2), NOW);
  expect(cards.map((one) => one.approval?.id ?? one.n.id)).toEqual(["merge", "deploy", "theirs", "n4"]);
});

test("a request read after its notification takes the very same card", () => {
  const waiting = [asks("n1", "merge")];
  const merge = approval({ id: "merge", expiresAt: LATER });
  const before = waitingOnes(waiting, new Map(), [], NOW);
  const after = waitingOnes(waiting, byId([merge]), [merge], NOW);
  expect(before[0]?.approval).toBeUndefined();
  expect(after[0]?.approval).toBe(merge);
  expect(keys(after)).toEqual(keys(before));
});

test("nothing takes the place of a card on screen: what comes stands after it, and one decided keeps its own", () => {
  const one = (key: string): WaitingOne => ({ key, n: notification({ id: key }) });
  const drawn = [one("b"), one("c"), one("d")];
  // "a" just came and leads the list; "c" was decided here, "d" somewhere else.
  const next = [one("a"), one("b")];
  expect(keys(steadyCards(drawn, next, (was) => (was.key === "c" ? was : null)))).toEqual(["b", "c", "a"]);
});
