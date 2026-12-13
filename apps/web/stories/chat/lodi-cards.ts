import type { AgentProposalCard, TeamProposalCard } from "@agenteschat/client";
import type { TeamWeekCard } from "@agenteschat/client/lib/team-week";
import { ADA_ID, ATLAS_ID, type FakeState, GENERAL_ID, LODI_ID, NOW, seedDm, withRightHand } from "../../test/fake-api";
import { lineOf } from "./open-page";

const weekCard = (): TeamWeekCard => ({
  kind: "team_week",
  forUserId: "u-walter",
  from: "2026-10-07",
  to: "2026-10-14",
  timezone: "America/New_York",
  stats: { done: 46, stuck: 3, waiting: 0, spentNanoUsd: 41_000_000_000, budgetNanoUsd: 80_000_000_000 },
  worked: [{ kind: "runs", agentId: ADA_ID, channelId: GENERAL_ID, count: 38 }],
  rows: [
    {
      id: "routine:ada",
      kind: "routine",
      agentId: ADA_ID,
      channelId: "dm",
      dm: true,
      text: "Send the day's summary",
      count: 3,
      hour: 18,
    },
    {
      id: "stalled:t",
      kind: "stalled",
      issueId: "t-10",
      number: 10,
      title: "The team's skills",
      steps: [12, 13, 14],
      onNumber: 11,
      hours: 4,
      agentId: ADA_ID,
    },
  ],
  proposalIds: [],
  done: {},
  dismissedAt: null,
});

/** A card in Lodi's DM, shared by the web stories and phone pictures. */
function lodiCard(s: FakeState, body: string, meta: Record<string, unknown>) {
  withRightHand(s);
  const author = { type: "agent" as const, id: LODI_ID };
  const channelId = seedDm(s, author, { ago: 10, body: "Hi" });
  s.messages.push(lineOf("m-card", channelId, author, body, 1, { meta }));
  return s;
}

export function lodiProposal(s: FakeState, card: TeamProposalCard | AgentProposalCard) {
  if (card.kind === "agent_proposal") {
    const { name } = card.params.draft;
    return lodiCard(s, `Proposed a new agent, ${name}.`, {
      bodyCode: card.kind,
      bodyParams: { name },
      actionCard: card,
    });
  }
  const names = card.params.agents.map((agent) => agent.name).join(", ");
  return lodiCard(s, `Proposed a team: ${names}.`, {
    bodyCode: card.kind,
    bodyParams: { names },
    actionCard: card,
  });
}

export function lodiWeek(s: FakeState, card = weekCard()) {
  const daily = card.period === "day";
  return lodiCard(s, daily ? "Your day's summary is ready" : "Your team's week is ready", {
    bodyCode: card.kind,
    bodyParams: { from: card.from, to: card.to, ...(daily ? { period: "day" } : {}) },
    actionCard: card,
  });
}

/** Only the ids go in the message. Both screens read the current rows from the same history as Undo. */
export const lodiImprovements = (kind: "day" | "week" | "asked" | "undone") => (s: FakeState) => {
  const [ada, atlas] = s.proposals;
  if (!ada || !atlas) throw new Error("Missing proposal fixtures");
  const improvementIds = [ada.id, atlas.id];
  const at = new Date(NOW.getTime() - 3_600_000).toISOString();
  const applied = {
    status: "accepted" as const,
    canDecide: false,
    undoable: true,
    decidedAt: at,
    why: "",
    evidence: [],
  };
  Object.assign(ada, applied, {
    title: "Link figures to their sources",
    before: "Write a short report.",
    after: "Write a short report.\n\n- Link each figure to its source.",
    review: "The team asked to check the numbers before sharing a report.",
    reviewLocale: "en",
    reviewed: true,
    examples: 3,
    decidedByAgent: { agentId: ADA_ID, name: "Ada" },
  });
  Object.assign(atlas, applied, {
    target: {
      type: "skill",
      name: kind === "week" ? "summarize-revenue-across-every-month-and-operating-region" : "sales-summary",
      skillId: "s",
      agentId: ATLAS_ID,
    },
    title: "Summarize sales by region",
    before: "",
    after: "Breaks down weekly sales by region and flags missing totals.",
    skillChange: "created",
    decidedByAgent: { agentId: ATLAS_ID, name: "Atlas" },
  });
  if (kind === "asked") {
    return lodiCard(s, "Your summary is ready", {
      bodyCode: "action_open_page",
      actionCard: {
        kind: "open_page",
        forUserId: "u-walter",
        params: { page: "proposals", improvementIds, why: "Here’s what your agents improved this week." },
      },
    });
  }
  if (kind === "undone") {
    Object.assign(ada, {
      status: "undone",
      undoable: false,
      undoneAt: NOW.toISOString(),
      undoneBy: { userId: "u-walter", name: "Walter" },
    });
  }
  const card = weekCard();
  if (kind !== "week") {
    card.period = "day";
    card.from = "2026-10-13";
    card.worked = [];
    card.rows = [];
  }
  return lodiWeek(s, { ...card, improvementIds });
};
