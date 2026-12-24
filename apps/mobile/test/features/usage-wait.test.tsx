import { expect, test } from "bun:test";
import type { Message } from "@agenteschat/client";
import { ATLAS_ID, controls, GENERAL_ID, meWithRole, phone, press, seedState, show } from "../render";

const { UsageWaitCancel } = await import("../../src/features/ai/UsagePauseCard");

const waiting = {
  id: "m-wait",
  channelId: GENERAL_ID,
  threadId: null,
  author: { type: "agent", id: ATLAS_ID },
  body: "",
  meta: { bodyCode: "plan_limit_wait", usageWait: { runId: "r1" } },
  createdAt: "2026-10-01T00:00:00Z",
} as unknown as Message;

test("an agent that waits for its plan's limit offers another AI to who may change it", async () => {
  await show(<UsageWaitCancel message={waiting} />);
  await press("More options");
  expect(controls().slice(0, 2)).toEqual(["Connect an AI", "Choose who thinks"]);
  await press("Choose who thinks");
  expect(phone.opened).toEqual([`/agent-ai/${ATLAS_ID}`]);

  const state = seedState();
  for (const a of state.agents) a.ownerUserId = "u-joao";
  meWithRole(state, []);
  await show(<UsageWaitCancel message={waiting} />, { state });
  if (controls().includes("More options")) await press("More options");
  expect(controls()).not.toContain("Choose who thinks");
});
