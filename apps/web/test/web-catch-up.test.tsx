import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, keys, type Message, openConversation } from "@agenteschat/client";
import { focusManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { act, cleanup } from "@testing-library/react";
import { STALE_MS } from "@/app/query-client";
import * as catchUps from "@/realtime/catch-up";
import { ADA_ID, ATLAS_ID, ENG_ID, GENERAL_ID, ORG_ID } from "./fake-api";
import { renderApp, screen, settle } from "./render";
import { watchedApi } from "./watched-api";

/*
 * The socket back after a gap: the first reads are what the person sees and what waits on them, the rest of the page
 * reads later, a hidden tab reads almost nothing, and nothing is read twice.
 */

const { createCatchUp, REST_AFTER_MS, REST_AT_ONCE } = catchUps;
const pause = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

function tab(state: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  Object.defineProperty(document, "hidden", { value: state === "hidden", configurable: true });
  // As in a browser: the document's own listeners first, then the window's.
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(document, "hidden");
  focusManager.setFocused(undefined);
});

describe("the whole app", () => {
  /** The rest waits this long here, long enough to tell it from the first reads. */
  const REST_MS = 1_200;
  let real: { mockRestore(): void };
  beforeEach(() => {
    real = spyOn(catchUps, "createCatchUp").mockImplementation((qc, api, orgId) =>
      createCatchUp(qc, api, orgId, { restAfterMs: [REST_MS, REST_MS] }),
    );
  });
  afterEach(() => real.mockRestore());

  /** #eng open with `panel`, after #general and a DM the pool keeps. */
  async function open(panel: { agent?: string; thread?: string } = { agent: ADA_ID }) {
    const watched = watchedApi();
    const { services, router, sockets } = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: watched.api });
    const qc = services.queryClient;
    // The app's own (`createQueryClient`).
    qc.setDefaultOptions({ queries: { retry: false, staleTime: STALE_MS, refetchOnWindowFocus: false } });
    await act(async () => sockets.last().open());
    const go = async (to: string, params: object, search: object = {}) => {
      await act(() => router.navigate({ to, params: { orgId: ORG_ID, ...params }, search } as never));
      await settle(8);
    };
    const confirm = () => act(async () => sockets.last().push({ type: "subscribed", channelId: ENG_ID }));
    await go("/org/$orgId/dm/agent/$agentId", { agentId: ATLAS_ID });
    await go("/org/$orgId/c/$channelId", { channelId: ENG_ID }, panel);
    await confirm();
    await pause(700);
    /** The socket closes with `code` and is back, its channel confirmed; forgets what was asked before. */
    const reconnect = async (code: number, meanwhile = () => {}) => {
      await act(async () => sockets.last().drop(code));
      meanwhile();
      await pause(650);
      watched.asked.length = 0;
      watched.calls.length = 0;
      await act(async () => sockets.last().open());
      await confirm();
    };
    const messageReads = () =>
      watched.calls
        .filter((c) => c.name === "chat.messages")
        .map(({ args }) => {
          const { threadId, limit } = args[2] as { threadId?: string; limit: number };
          return `${args[1] === ENG_ID ? "eng" : String(args[1])}${threadId ? "/thread" : ""}:${limit}`;
        });
    return { ...watched, qc, go, sockets, reconnect, messageReads };
  }

  for (const [name, code, first] of [
    ["a short gap", 1001, 13],
    ["a long one", 1012, 17],
  ] as const)
    test(`${name}: what is seen and what waits on me read first, the rest later, each once`, async () => {
      const app = await open();
      await app.reconnect(code);
      await pause(900);
      const soon = [...app.asked];
      expect(soon).toEqual(
        expect.arrayContaining([
          "orgs.boot",
          "calls.ringing",
          "notifications.waiting",
          "notifications.list",
          "notifications.talkAsks",
          "missions.list",
          "browser.agentHandoff",
          "agents.activeRuns",
        ]),
      );
      expect(app.messageReads()).toEqual(code === 1001 ? ["eng:20"] : expect.arrayContaining(["eng:20", "eng:100"]));
      // Neither the agent's page in the panel nor the lists around.
      for (const late of ["agents.detail", "agents.brain", "wiki.tree", "machines.list", "orgs.overview"])
        expect(soon).not.toContain(late);
      expect(soon.length).toBeLessThanOrEqual(first);
      await pause(1_200);
      console.info(`${name}: ${soon.length} requests in the first second, ${app.asked.length} in all`);
      for (const late of ["agents.detail", "agents.brain", "wiki.tree", "machines.list", "orgs.overview"])
        expect(app.asked).toContain(late);
      // One conversation, whichever the pool keeps: its news, then its page whole.
      expect(app.messageReads().sort()).toEqual(["eng:100", "eng:20"]);
      const asks = app.calls.filter((c) => c.name !== "chat.messages").map((c) => c.name + JSON.stringify(c.args));
      expect(asks.filter((a, i) => asks.indexOf(a) !== i)).toEqual([]);
      if (code === 1001) expect(app.asked).not.toContain("orgs.sidebarItems");
    }, 15_000);

  test("a conversation kept in the background reads when it is shown, with what was said meanwhile", async () => {
    const app = await open({});
    await app.reconnect(1001, () => {
      app.state.messages.push({
        ...(app.state.messages[0] as Message),
        id: "m-gap",
        channelId: GENERAL_ID,
        threadId: null,
        body: "Enviado durante a queda",
        createdAt: new Date().toISOString(),
      });
    });
    await pause(200);
    expect(app.messageReads()).toEqual(["eng:20"]);
    await app.go("/org/$orgId/c/$channelId", { channelId: GENERAL_ID });
    expect(app.messageReads()).toContain(`${GENERAL_ID}:100`);
    expect(screen().getAllByText("Enviado durante a queda").length).toBeGreaterThan(0);
  }, 15_000);

  test("a card decided meanwhile, the newest message, says so with the first reads", async () => {
    const app = await open({});
    const card = (status: string) => ({
      ...(app.state.messages[0] as Message),
      id: "m-cal",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent" as const, id: ADA_ID },
      body: "Revisão do PR",
      meta: {
        bodyCode: "calendar_proposal",
        bodyParams: { title: "Revisão do PR" },
        calendarProposalId: "p-cal",
        calendarProposal: {
          id: "p-cal",
          agentId: ADA_ID,
          requesterUserId: "u-walter",
          title: "Revisão do PR",
          start: new Date(Date.now() + 86_400_000).toISOString(),
          end: new Date(Date.now() + 88_200_000).toISOString(),
          participants: [],
          note: null,
          status,
        },
      },
      createdAt: new Date().toISOString(),
    });
    const pending = card("pending");
    app.state.messages.push(pending);
    await app.reconnect(1001);
    await pause(200);
    const confirm = () => screen().queryByRole("button", { name: "Confirmar" });
    expect(confirm()).not.toBeNull();
    await app.reconnect(1001, () => {
      app.state.messages[app.state.messages.indexOf(pending)] = { ...card("confirmed"), createdAt: pending.createdAt };
    });
    await pause(200);
    expect(app.messageReads()).toEqual(["eng:20"]);
    expect(confirm()).toBeNull();
    expect(screen().getAllByText(/Evento criado/).length).toBeGreaterThan(0);
  }, 15_000);

  test("a thread beside its channel: each list's news are read once, not once per screen", async () => {
    const app = await open({ thread: "m-1" });
    await app.reconnect(1001);
    await pause(200);
    expect(app.messageReads().sort()).toEqual(["eng/thread:20", "eng:20"]);
    expect(app.asked.filter((a) => a === "agents.activeRuns")).toHaveLength(1);
  }, 15_000);

  test("an open task's comments are read once, with the first reads", async () => {
    const app = await open({});
    await app.go("/org/$orgId/issues/$number", { number: "128" });
    await app.reconnect(1001);
    await pause(200);
    expect(app.asked.filter((a) => a === "issues.activity")).toHaveLength(1);
    await pause(1_300);
    expect(app.asked.filter((a) => a === "issues.activity")).toHaveLength(1);
    expect(app.asked).toContain("issues.get");
  }, 15_000);

  for (const code of [1001, 1012])
    test(`a hidden tab (${code}) reads what its title counts, and the rest once it shows, each once`, async () => {
      const app = await open();
      const before = document.title;
      await act(async () => tab("hidden"));
      await app.reconnect(code, () => {
        const dm = app.state.dms[0];
        if (!dm) throw new Error("the seed's DM");
        app.state.dms[0] = { ...dm, unread: 3 };
      });
      await pause(300);
      // Only the call that may ring, which is over before anyone looks.
      expect(app.asked).toEqual(["calls.ringing"]);
      expect(document.title).toBe(before);
      await pause(1_300);
      expect(app.asked.slice(1).sort()).toEqual(["chat.channels", "dms.list", "notifications.count"]);
      const total = (title: string) => Number(/^\((\d+)\)/.exec(title)?.[1] ?? 0);
      expect(total(document.title)).toBe(3);
      app.asked.length = 0;
      app.calls.length = 0;
      // On its way while what reads on focus decides.
      app.takes.boot = 100;
      await act(async () => tab("visible"));
      await pause(300);
      for (const own of ["chat.channels", "dms.list", "agents.list", "orgs.members", "machines.outages"])
        expect(app.asked).not.toContain(own);
      // The person came back at a moment of their own: the page behind them doesn't wait, only for what goes first.
      const boot = app.asked.indexOf("orgs.boot");
      expect(app.asked.indexOf("agents.detail")).toBeGreaterThan(boot);
      for (const first of ["notifications.waiting", "agents.activeRuns", "chat.messages"])
        expect(app.asked.indexOf(first)).toBeWithin(0, app.asked.indexOf("agents.detail"));
      expect(app.messageReads()[0]).toBe(code === 1001 ? "eng:20" : "eng:100");
      await pause(500);
      const asks = app.calls.filter((c) => c.name !== "chat.messages").map((c) => c.name + JSON.stringify(c.args));
      expect(asks.filter((a, i) => asks.indexOf(a) !== i)).toEqual([]);
    }, 15_000);
});

describe("the rest", () => {
  const msg = (id: string, over: Partial<Message> = {}) =>
    ({ id, channelId: "c1", body: id, createdAt: "2026-01-01T00:00:00.000Z", reactions: [], ...over }) as Message;

  /** A client that shows these keys, each read noted, held (`hold`) until its turn in `waiting`, failing while `down`. */
  function shows(...shown: (readonly unknown[])[]) {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: () => server.down, retryDelay: 10_000, staleTime: STALE_MS } },
    });
    const server = { down: false };
    const reads: string[] = [];
    const waiting: (() => void)[] = [];
    const lists = new Map<string, unknown>();
    let held = false;
    const show = (queryKey: readonly unknown[]) => {
      const name = queryKey.slice(2).join("/");
      return new QueryObserver(qc, {
        queryKey,
        queryFn: async () => {
          reads.push(name);
          if (server.down) throw new Error("no answer");
          const answer = lists.get(name) ?? [];
          if (held) await new Promise<void>((r) => waiting.push(r));
          return answer;
        },
      }).subscribe(() => {});
    };
    for (const key of shown) qc.setQueryData(key, []);
    const offs = shown.map(show);
    return {
      qc,
      reads,
      lists,
      show,
      hold: (on = true) => (held = on),
      server,
      waiting,
      close: () => {
        for (const off of offs) off();
      },
    };
  }
  const api = { orgs: {} } as ApiClient;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const soon = { restAfterMs: [40, 40] as const, hidden: () => false };

  test("waits 5 to 30 seconds, and goes a few at a time", async () => {
    expect(REST_AFTER_MS).toEqual([5_000, 30_000]);
    const pages = Array.from({ length: 8 }, (_, i) => keys.agentDetail("o1", `a${i}`));
    const s = shows(...pages);
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    s.hold();
    catchUp.run(true);
    await wait(10);
    expect(s.reads).toEqual([]);
    await wait(60);
    expect(s.reads).toHaveLength(REST_AT_ONCE);
    for (const go of s.waiting.splice(0)) go();
    await wait(10);
    expect(s.reads).toHaveLength(2 * REST_AT_ONCE);
    catchUp.stop();
    s.close();
  });

  test("a second gap while it waits reads each once", async () => {
    const s = shows(keys.agentDetail("o1", "a1"), keys.wikiTree("o1"));
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    catchUp.run(false);
    await wait(15);
    catchUp.run(true);
    await wait(90);
    expect(s.reads.sort()).toEqual(["agent/a1/detail", "wiki/tree"]);
    catchUp.stop();
    s.close();
  });

  test("a short gap right after a long one keeps what the long one still owes", async () => {
    const s = shows(keys.agentDetail("o1", "a1"), keys.sidebarItems("o1"), keys.credentials("o1"));
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    catchUp.run(true);
    await wait(15);
    catchUp.run(false);
    await wait(90);
    expect(s.reads.sort()).toEqual(["agent/a1/detail", "credentials", "sidebar-items"]);
    catchUp.stop();
    s.close();
  });

  test("a gap while the rest is being read waits its turn again", async () => {
    const pages = Array.from({ length: 8 }, (_, i) => keys.agentDetail("o1", `a${i}`));
    const s = shows(...pages);
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    s.hold();
    catchUp.run(true);
    await wait(60);
    expect(s.reads).toHaveLength(REST_AT_ONCE);
    s.hold(false);
    catchUp.run(true);
    for (const go of s.waiting.splice(0)) go();
    await wait(15);
    expect(s.reads).toHaveLength(REST_AT_ONCE);
    await wait(80);
    expect(new Set(s.reads).size).toBe(8);
    catchUp.stop();
    s.close();
  });

  test("back at the tab or on the network, the rest waits only for the first reads", async () => {
    const s = shows(keys.waiting("o1"), keys.agentDetail("o1", "a1"));
    const catchUp = createCatchUp(s.qc, api, "o1", { restAfterMs: [5_000, 5_000], hidden: () => false });
    s.hold();
    catchUp.shown();
    catchUp.run(true);
    await wait(20);
    expect(s.reads).toEqual(["notifications/waiting"]);
    for (const go of s.waiting.splice(0)) go();
    await wait(20);
    expect(s.reads).toEqual(["notifications/waiting", "agent/a1/detail"]);
    // One still waiting its turn as the person comes back goes too.
    s.hold(false);
    for (const go of s.waiting.splice(0)) go();
    await wait(5);
    catchUp.stop();
    const later = createCatchUp(s.qc, api, "o1", { restAfterMs: [5_000, 5_000], hidden: () => false });
    later.run(true);
    await wait(20);
    s.reads.length = 0;
    later.shown();
    await wait(20);
    expect(s.reads).toEqual(["agent/a1/detail"]);
    later.stop();
    s.close();
  });

  test("a read that left before the socket was back doesn't stand for the catch-up's", async () => {
    const s = shows(keys.waiting("o1"), keys.agentDetail("o1", "a1"));
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    s.hold();
    void s.qc.invalidateQueries({ queryKey: keys.org("o1") });
    await wait(5);
    s.lists.set("notifications/waiting", ["new"]).set("agent/a1/detail", ["new"]);
    s.hold(false);
    catchUp.back();
    catchUp.run(true);
    for (const go of s.waiting.splice(0)) go();
    await wait(15);
    expect(s.qc.getQueryData<unknown>(keys.waiting("o1"))).toEqual(["new"]);
    await wait(80);
    expect(s.qc.getQueryData<unknown>(keys.agentDetail("o1", "a1"))).toEqual(["new"]);
    expect(s.reads).toHaveLength(4);
    catchUp.stop();
    s.close();
  });

  test("the server back, a read waiting for its next try is asked at once, one with nothing to show too", async () => {
    const s = shows(keys.waiting("o1"));
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    s.server.down = true;
    void s.qc.invalidateQueries({ queryKey: keys.waiting("o1") });
    const off = s.show(keys.agentDetail("o1", "a1"));
    await wait(10);
    s.server.down = false;
    s.reads.length = 0;
    catchUp.back();
    catchUp.run(false);
    await wait(15);
    expect(s.reads.sort()).toEqual(["agent/a1/detail", "notifications/waiting"]);
    expect(s.qc.getQueryState(keys.waiting("o1"))?.fetchStatus).toBe("idle");
    off();
    catchUp.stop();
    s.close();
  });

  test("a page opened meanwhile reads at once, and not again with the rest", async () => {
    const s = shows(keys.wikiTree("o1"));
    s.qc.setQueryData(keys.agentDetail("o1", "a1"), {});
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    catchUp.run(false);
    const off = s.show(keys.agentDetail("o1", "a1"));
    const again = s.show(keys.wikiTree("o1"));
    await wait(10);
    expect(s.reads.sort()).toEqual(["agent/a1/detail", "wiki/tree"]);
    await wait(80);
    expect(s.reads).toHaveLength(2);
    off();
    again();
    catchUp.stop();
    s.close();
  });

  test("an event that patches a list before its turn doesn't stand for the read it still owes", async () => {
    const s = shows(keys.issues("o1"));
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    catchUp.run(false);
    s.qc.setQueryData(keys.issues("o1"), [{ id: "from an event" }]);
    await wait(90);
    expect(s.reads).toEqual(["issues"]);
    catchUp.stop();
    s.close();
  });

  test("cards the conversation's news brought whole are left; others and another workspace's are as they should be", async () => {
    const s = shows(
      keys.poll("o1", "old"),
      keys.poll("o1", "new"),
      keys.agentDetail("o2", "a1"),
      keys.sidebarItems("o1"),
    );
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    await wait(5);
    catchUp.back();
    s.qc.setQueryData(keys.poll("o1", "new"), []);
    catchUp.run(false);
    await wait(90);
    expect(s.reads).toEqual(["polls/old"]);
    // Everything of this workspace after a long gap.
    catchUp.run(true);
    await wait(90);
    expect(s.reads.sort()).toEqual(["polls/new", "polls/old", "polls/old", "sidebar-items"]);
    catchUp.stop();
    s.close();
  });

  test("after a short gap the open conversation's page reads whole late, its reactions with it", async () => {
    const page = keys.messages("o1", "c1");
    const s = shows(page);
    const close = openConversation(s.qc, "o1", "c1");
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    const liked = [{ reaction: "+1", userIds: ["u2"] }] as Message["reactions"];
    s.lists.set("channel/c1/messages", [msg("m-1", { reactions: liked }), msg("m-2")]);
    s.qc.setQueryData(keys.reactions("o1", "m-1"), [], { updatedAt: Date.now() - 1000 });
    catchUp.run(false);
    await wait(10);
    expect(s.reads).toEqual([]);
    await wait(80);
    expect(s.reads).toEqual(["channel/c1/messages"]);
    expect(s.qc.getQueryData(keys.reactions("o1", "m-1"))).toEqual(liked);
    // Nobody asked for the other's: nothing is made up for it.
    expect(s.qc.getQueryData(keys.reactions("o1", "m-2"))).toBeUndefined();
    close();
    catchUp.stop();
    s.close();
  });

  test("a page whose late read is cancelled puts no older reaction over what was heard since", async () => {
    const page = keys.messages("o1", "c1");
    const mine = [{ reaction: "+1", userIds: ["u1"] }] as Message["reactions"];
    const s = shows(page);
    s.qc.setQueryData(page, [msg("m-1")]);
    const close = openConversation(s.qc, "o1", "c1");
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    s.qc.setQueryData(keys.reactions("o1", "m-1"), mine);
    await wait(5);
    s.hold();
    catchUp.run(false);
    await wait(60);
    expect(s.reads).toEqual(["channel/c1/messages"]);
    // As pinning a message does: the read ends, and the list changes before the server answers.
    void s.qc.cancelQueries({ queryKey: page });
    s.qc.setQueryData<Message[]>(page, (list) => list?.map((m) => ({ ...m, pinned: true })));
    await wait(10);
    expect(s.qc.getQueryData(keys.reactions("o1", "m-1"))).toEqual(mine);
    close();
    catchUp.stop();
    s.close();
  });

  test("a page already being read as its turn comes puts no older reaction over what was heard since it left", async () => {
    const page = keys.messages("o1", "c1");
    const mine = [{ reaction: "+1", userIds: ["u1"] }] as Message["reactions"];
    const s = shows(page);
    s.lists.set("channel/c1/messages", [msg("m-1")]);
    const close = openConversation(s.qc, "o1", "c1");
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    catchUp.run(false);
    s.hold();
    void s.qc.refetchQueries({ queryKey: page });
    await wait(5);
    s.qc.setQueryData(keys.reactions("o1", "m-1"), mine);
    await wait(60);
    for (const go of s.waiting.splice(0)) go();
    await wait(10);
    expect(s.reads).toEqual(["channel/c1/messages"]);
    expect(s.qc.getQueryData(keys.reactions("o1", "m-1"))).toEqual(mine);
    close();
    catchUp.stop();
    s.close();
  });

  test("a tab hidden while the rest waits reads it after it shows again", async () => {
    const s = shows(keys.wikiTree("o1"));
    let away = false;
    const catchUp = createCatchUp(s.qc, api, "o1", { ...soon, hidden: () => away });
    catchUp.run(false);
    away = true;
    await wait(80);
    expect(s.reads).toEqual([]);
    away = false;
    catchUp.shown();
    await wait(80);
    expect(s.reads).toEqual(["wiki/tree"]);
    catchUp.stop();
    s.close();
  });

  test("the open task's comments and what waits on someone read first", async () => {
    const first = [
      keys.issueActivity("o1", "i1"),
      keys.waiting("o1"),
      keys.notificationList("o1", "all"),
      keys.missionPart("o1", "ms1", "decisions"),
      keys.talkAsks("o1", "c1"),
      keys.agentBrowserHandoff("o1", "a1"),
      keys.joinRequests("o1"),
      ["org", "o1", "calls", "live"],
      keys.me,
      keys.computerSetup("o1"),
    ];
    const s = shows(...first, keys.missionPart("o1", "ms1", "files"));
    const catchUp = createCatchUp(s.qc, api, "o1", soon);
    catchUp.run(false);
    await wait(10);
    expect(s.reads.sort()).toEqual(first.map((k) => k.slice(2).join("/")).sort());
    catchUp.stop();
    s.close();
  });
});
