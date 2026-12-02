import { expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { RecentPlace } from "../src/api/types";
import { recentDid, recentFace, recentName, recentTarget, recentWhere } from "../src/lib/recents";

const pt = i18next.createInstance();
void pt.init({ lng: "pt-BR", resources, initAsync: false, interpolation: { escapeValue: false } });
const t: TFunction = pt.t.bind(pt);

const place = (p: Partial<RecentPlace>): RecentPlace => ({
  kind: "channel",
  channelId: "c1",
  threadId: null,
  title: "vendas",
  channelName: null,
  with: null,
  issueNumber: null,
  artifactId: null,
  codeSessionId: null,
  at: "2026-12-01T14:05:00.000Z",
  did: "read",
  lastMessage: null,
  unread: false,
  ...p,
});

test("each kind opens where it lives, a DM by who it is with", () => {
  expect(recentTarget(place({}))).toEqual({ to: "/org/$orgId/c/$channelId", params: { channelId: "c1" } });
  expect(recentTarget(place({ kind: "thread", threadId: "r1" }))).toMatchObject({ params: { threadId: "r1" } });
  expect(recentTarget(place({ kind: "task", issueNumber: 7 }))).toMatchObject({ params: { number: "7" } });
  expect(recentTarget(place({ kind: "file", artifactId: "f1" }))).toMatchObject({ params: { fileId: "f1" } });
  expect(recentTarget(place({ kind: "code", codeSessionId: "s1" }))).toMatchObject({ params: { sessionId: "s1" } });
  const withAgent = place({ kind: "dm", title: null, with: { type: "agent", id: "a1", name: "Nina" } });
  expect(recentTarget(withAgent)).toMatchObject({ to: "/org/$orgId/dm/agent/$agentId", params: { agentId: "a1" } });
  expect(recentName(withAgent)).toBe("Nina");
  expect(recentFace(withAgent)).toEqual({ type: "agent", id: "a1" });
});

test("its name, where it lives and what I did there, in the reader's words", () => {
  const now = Date.parse("2026-12-01T14:17:00.000Z");
  expect(recentName(place({}))).toBe("#vendas");
  expect(recentWhere(t, place({ kind: "thread", threadId: "r1", channelName: "vendas" }))).toBe("Thread em #vendas");
  const inDm = place({ kind: "thread", threadId: "r1", with: { type: "person", id: "u2", name: "Bia" } });
  expect(recentWhere(t, inDm)).toBe("Thread com Bia");
  expect(recentWhere(t, place({ kind: "task" }))).toBe("Tarefa");
  expect(recentDid(t, place({ did: "wrote" }), now)).toBe("Você escreveu há 12 min");
  const byApp = {
    author: { type: "app" as const, id: null },
    excerpt: "",
    meta: null,
    mediaKind: null,
    createdAt: "",
    mine: false,
  };
  expect(recentFace(place({ lastMessage: byApp }))).toBeNull();
  const byAgent = { ...byApp, author: { type: "agent" as const, id: "a1" } };
  expect(recentFace(place({ lastMessage: byAgent }))).toEqual({ type: "agent", id: "a1" });
  expect(
    recentFace(place({ lastMessage: { ...byAgent, author: { type: "person", id: "me" }, mine: true } })),
  ).toBeNull();
});
