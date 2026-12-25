import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message, WorkView } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { InPlaceContext } from "@/components/InPlace";
import { IssueTakenLine, IssueWorkCard } from "@/components/IssueWork";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderPage, settle } from "./render";

afterEach(() => cleanup());

describe("asking an agent to implement an issue", () => {
  test("the DM thread's root is a card: who asked, the number, the title, the live status and 'Ver issue'", async () => {
    const api = createFakeApi(seedState());
    const issue = await api.issues.create(ORG_ID, { title: "Login quebra no Safari" });
    await renderPage(
      <IssueWorkCard
        work={{ issueId: issue.id, number: issue.number, title: "Título antigo", agentId: ADA_ID }}
        authorId={null}
      />,
      { api, org: true },
    );
    await settle(3);
    const card = document.querySelector(".iw-card") as HTMLElement;
    expect(card.textContent).toContain("Você pediu a tarefa");
    expect(card.textContent).toContain(`#${issue.number}`);
    // The issue's current title and status, not the copy in the message.
    expect(card.textContent).toContain("Login quebra no Safari");
    expect(card.textContent).toContain("A fazer");
    const open = [...card.querySelectorAll("a")].find((a) => a.textContent?.includes("Ver tarefa"));
    expect(open?.getAttribute("href")).toBe(`/org/${ORG_ID}/issues/${issue.number}`);
    // Nothing internal: no ids, no instructions.
    expect(card.textContent).not.toContain(issue.id);
    expect(card.textContent).not.toContain("comment_issue");
  });

  describe("where the task came from: its card, live until it ends", () => {
    const work = (over: Partial<WorkView> = {}): WorkView => ({
      id: "w1",
      agentId: ADA_ID,
      channelId: "ch-task",
      title: "Corrigir o checkout",
      status: "live",
      state: "working",
      how: "agent",
      anchorMessageId: "start",
      threadId: null,
      homeThreadId: null,
      runId: "r1",
      requestedByUserId: "u-walter",
      startedAt: new Date(Date.now() - 4_000_000).toISOString(),
      finishedAt: null,
      nextUpdateAt: null,
      lastUpdate: { text: "Achei a causa no cupom.", at: new Date().toISOString(), seq: 1 },
      question: null,
      plan: [],
      issue: { id: "i24", number: 24 },
      resultMessageId: null,
      queuePosition: null,
      pausedUntil: null,
      canceledByUserId: null,
      errorCode: null,
      ...over,
    });

    async function taken(backgroundWork: WorkView | null) {
      const api = createFakeApi(seedState());
      const issue = await api.issues.create(ORG_ID, { title: "Checkout quebra" });
      const get = api.issues.get;
      const conversation = {
        channelId: "ch-task",
        rootId: "talk",
        count: 1,
        lastAt: null,
        participants: [],
        working: false,
      };
      api.issues.get = async (...args) => ({
        ...(await get(...args)),
        status: "in_progress",
        conversation,
        backgroundWork,
      });
      const message: Message = {
        id: "m-taken",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body: `Took issue #${issue.number}: Checkout quebra`,
        mentionedAgentIds: [],
        agentRunId: null,
        meta: {
          issueTaken: { issueId: issue.id, number: issue.number, title: "Checkout quebra", agentId: ADA_ID },
          bodyCode: "issue_taken",
          bodyParams: { number: issue.number },
        },
        createdAt: new Date().toISOString(),
      };
      const opened: unknown[][] = [];
      const { router } = await renderPage(
        <InPlaceContext.Provider value={{ issue: (...args) => opened.push(args) }}>
          <IssueTakenLine message={message} />
        </InPlaceContext.Provider>,
        { api, org: true },
      );
      await settle(3);
      const card = document.querySelector(".work-card") as HTMLElement;
      const press = (name: string) => act(async () => fireEvent.click(within(card).getByRole("button", { name })));
      return { card, issue, opened, press, router };
    }

    test("while it works: who took it, its last message and one way into its conversation", async () => {
      const { card, issue, opened, press } = await taken(work());
      expect(card.textContent).toContain(`Checkout quebra #${issue.number}`);
      expect(card.textContent).toContain("Ada pegou esta tarefa");
      expect(card.textContent).toContain("Trabalhando 1\u00a0h");
      expect(card.textContent).toContain("Achei a causa no cupom.");
      expect(within(card).queryByRole("button", { name: "Ver resultado" })).toBeNull();
      await press("Abrir conversa");
      expect(opened).toEqual([[issue.number, { at: undefined }]]);
    });

    test("once it ended: how it ended, its last words, and the result where it was posted", async () => {
      const startedAt = new Date(0).toISOString();
      const finishedAt = new Date(4_200_000).toISOString();
      const { card, issue, opened, press } = await taken(
        work({
          status: "done",
          state: null,
          startedAt,
          finishedAt,
          resultMessageId: "report",
          result: { messageId: "report", text: "Corrigido: o cupom vazio travava o total." },
        }),
      );
      expect(card.textContent).toContain("Pronto 1\u00a0h");
      expect(card.textContent).toContain("Corrigido: o cupom vazio travava o total.");
      expect(card.textContent).not.toContain("Achei a causa no cupom.");
      expect(within(card).queryByRole("button", { name: /^Parar/ })).toBeNull();
      await press("Ver resultado");
      expect(opened).toEqual([[issue.number, { at: "report" }]]);
    });

    test("work that goes on in another conversation opens there, and its result where it was posted", async () => {
      const elsewhere = { channelId: ENG_ID, threadId: "request" };
      const live = await taken(work(elsewhere));
      await live.press("Abrir conversa");
      await settle(2);
      expect(live.router.state.location.pathname).toBe(`/org/${ORG_ID}/threads/request`);
      cleanup();
      const done = await taken(
        work({
          ...elsewhere,
          status: "done",
          state: null,
          finishedAt: new Date().toISOString(),
          resultMessageId: "report",
          result: { messageId: "report", text: "Corrigido." },
        }),
      );
      await done.press("Ver resultado");
      await settle(2);
      expect(done.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
      expect(done.router.state.location.search).toMatchObject({ m: "report" });
      expect([...live.opened, ...done.opened]).toEqual([]);
    });

    test("before its work starts it already shows, with the task's own status", async () => {
      const { card, issue, opened, press } = await taken(null);
      expect(card.textContent).toContain("Em andamento");
      await press("Abrir conversa");
      expect(opened).toEqual([[issue.number, { at: undefined }]]);
    });
  });
});
