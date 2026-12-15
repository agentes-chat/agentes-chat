import type { TeamWeekCard } from "@agenteschat/client/lib/team-week";
import { ADA_ID, ATLAS_ID, type FakeState, GENERAL_ID, LODI_ID, seedDm, withRightHand } from "../../test/fake-api";
import { notification } from "../../test/fakes/notifications";
import { lineOf } from "./open-page";

/**
 * The daily card in Lodi's DM as a morning note: the number the reader tracks, one question still waiting in their
 * inbox, what an agent learned, and the team's upkeep under "Your team". `business: "none"` draws the offer to connect
 * a billing or analytics app instead of the number.
 */
export function dailySummary(state: FakeState, over: Partial<TeamWeekCard> = {}) {
  withRightHand(state);
  const author = { type: "agent", id: LODI_ID } as const;
  const channelId = seedDm(state, author, { ago: 10, body: "Hi" });
  const since = "2026-10-12T15:31:00Z";
  const question = notification({
    id: "n-brief",
    kind: "agent_question",
    waiting: true,
    actors: [{ type: "agent", id: ADA_ID }],
    source: { channelId: GENERAL_ID, questionId: "q-brief" },
    latest: { text: "When should I send the report?" },
    updatedAt: since,
  });
  state.notifications = [question];
  const card: TeamWeekCard = {
    kind: "team_week",
    period: "day",
    forUserId: "u-walter",
    from: "2026-10-13",
    to: "2026-10-14",
    timezone: "America/New_York",
    stats: { done: 0, stuck: 0, waiting: 1, spentNanoUsd: 0, budgetNanoUsd: 0 },
    worked: [],
    rows: [
      { id: "waiting", kind: "waiting", count: 1, ids: [question.id], agentId: ADA_ID, since },
      {
        id: "learned:i-compare",
        kind: "learned",
        agentId: ATLAS_ID,
        channelId: GENERAL_ID,
        title: "The comparison page starts twice the trials the home page does",
      },
      {
        id: `stuck:${ATLAS_ID}`,
        kind: "stuck",
        agentId: ATLAS_ID,
        channelId: GENERAL_ID,
        dm: false,
        code: "computer",
        count: 1,
        held: true,
      },
      ...(over.business
        ? []
        : [
            {
              id: "kpi:mrr",
              kind: "kpi" as const,
              kpiId: "mrr",
              name: "MRR",
              value: 18400,
              prefix: "$",
              before: 17160,
              change: 7,
              higherIsBetter: true,
              place: null,
            },
          ]),
    ],
    proposalIds: [],
    done: {},
    dismissedAt: null,
    ...over,
  };
  state.messages.push(
    lineOf("m-day", channelId, author, "Your daily summary", 1, {
      meta: {
        bodyCode: "team_week",
        bodyParams: { period: card.period, from: card.from, to: card.to },
        actionCard: card,
      },
    }),
  );
  return state;
}
