import { expect, test } from "bun:test";
import type { Message } from "@agenteschat/client";
import { LODI_ID } from "../../../web/test/fake-api";
import { ADA_ID, press, seedState, show, words } from "../render";

const { TeamWeek } = await import("../../src/features/right-hand/TeamWeekCard");

test("a how-to says what applying does and opens to the whole lesson before it", async () => {
  const state = seedState();
  const learned = state.memories.find((m) => m.id === "mem-4");
  if (!learned) throw new Error("missing learning fixture");
  const message = {
    id: "m-week",
    channelId: "dm",
    author: { type: "agent", id: LODI_ID },
    body: "Your team's week is ready",
    meta: {
      actionCard: {
        kind: "team_week",
        forUserId: "u-walter",
        from: "2026-10-30",
        to: "2026-11-06",
        timezone: "America/Sao_Paulo",
        stats: { done: 1, stuck: 0, waiting: 0, spentNanoUsd: 0, budgetNanoUsd: 0 },
        worked: [],
        rows: [{ id: "howto:mem-4", kind: "howto", agentId: ADA_ID, itemId: "mem-4", title: "Payments", uses: 2 }],
        proposalIds: [],
        done: {},
        dismissedAt: null,
      },
    },
  } as unknown as Message;
  await show(<TeamWeek message={message} />, { state });
  expect(words()).toContain("Applying confirms this lesson.");
  expect(words()).not.toContain(learned.text);
  await press("See details");
  expect(words()).toContain(learned.text);
  await press("Hide details");
  expect(words()).not.toContain(learned.text);
});
