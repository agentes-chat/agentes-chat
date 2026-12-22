import { describe, expect, test } from "bun:test";
import type { Approval } from "@agenteschat/client";
import {
  ADA_ID,
  asked,
  controls,
  type FakeState,
  meAsAdmin,
  meWithRole,
  phone,
  press,
  pressable,
  seedState,
  show,
  type,
  words,
} from "../render";
import { approval } from "./fixtures";

const { ApprovalSheet } = await import("../../src/features/approvals/ApprovalSheet");
const { ApprovalDetailsScreen } = await import("../../src/features/approvals/RequestScreens");
const { ApprovalInline } = await import("../../src/features/chat/cards");

const now = () => new Date().toISOString();
const ofAda = { agentId: ADA_ID, messageId: "m1" };
const merge = (over: Partial<Approval> = {}) =>
  approval({
    ...ofAda,
    id: "merge",
    connector: "github",
    params: { owner: "acme", repo: "shop", pull_number: 42 },
    why: "The checks passed",
    ...over,
  });
/** A message that goes out: it can't be taken back. */
const send = (over: Partial<Approval> = {}) =>
  approval({
    ...ofAda,
    id: "send",
    tool: "gmail_send_email",
    scope: "gmail:send",
    connector: "gmail",
    params: { to: "rui@example.com", subject: "Quote", body: "Hi Rui" },
    why: "Rui asked for the price",
    ...over,
  });
const withApprovals = (...approvals: Approval[]) => Object.assign(seedState(), { approvals });

const Card = () => <ApprovalInline approvalId="merge" messageId="m1" />;
const Sheet = ({ id }: { id: string }) => <ApprovalSheet id={id} onClose={() => {}} />;

/** These words are on screen, in this order. */
function inOrder(...parts: string[]) {
  const at = parts.map((part) => words().indexOf(part));
  expect(parts.filter((_, i) => at[i] === -1)).toEqual([]);
  expect(at).toEqual(at.toSorted((a, b) => a - b));
}

describe("deciding a request", () => {
  test.each([
    ["its card in the conversation", <ApprovalInline key="card" approvalId="send" messageId="m1" />],
    ["its sheet", <Sheet key="sheet" id="send" />],
  ])("on %s, what can't be taken back is approved by a hold, never by a tap", async (_, ui) => {
    const { state } = await show(ui, { state: withApprovals(send()) });
    await press("Hold to approve");
    expect(asked(state, "approvals.approve")).toEqual([]);
    await press("Hold to approve", { hold: 800 });
    expect(asked(state, "approvals.approve").map((args) => args[1])).toEqual(["send"]);
  });

  test("what can be undone is approved by a tap", async () => {
    const { state } = await show(<Sheet id="merge" />, { state: withApprovals(merge()) });
    await press("Approve");
    expect(asked(state, "approvals.approve").map((args) => args[1])).toEqual(["merge"]);
  });

  test("refusing asks first, and sends the reason typed there", async () => {
    const { state } = await show(<Card />, { state: withApprovals(merge()) });
    await press("Decline");
    expect(asked(state, "approvals.refuse")).toEqual([]);
    await type(/Decline/, "Not today");
    await press("Decline");
    expect(asked(state, "approvals.refuse").map((args) => args.slice(1))).toEqual([["merge", "Not today"]]);
  });

  test("the card says what is asked, where and why before its buttons, and opens the whole request", async () => {
    await show(<Card />, { state: withApprovals(merge()) });
    inOrder("Merge PR #42", "acme/shop", "The checks passed", "Approve");
    await press("See details");
    expect(phone.opened).toEqual(["/approval/merge"]);
  });

  test("the sheet says who asks, why, what it does and that it can't be undone before its buttons", async () => {
    await show(<Sheet id="send" />, { state: withApprovals(send()) });
    inOrder("Ada asks for your approval", "Rui asked for the price", "can't be undone", "Hold to approve");
    await press("See details");
    expect(phone.opened).toEqual(["/approval-details/send"]);
  });

  test("the sheet warns of nothing on what can be undone", async () => {
    await show(<Sheet id="merge" />, { state: withApprovals(merge()) });
    expect(words()).not.toContain("can't be undone");
  });

  test("who may not decide gets no buttons, and reads who can", async () => {
    await show(<Sheet id="send" />, { state: withApprovals(send({ canDecide: false, ownerUserId: "u-joao" })) });
    expect(controls()).toEqual(["Close", "See details"]);
    expect(words()).toContain("Only João or an admin can decide.");
  });
});

describe("a request that ended", () => {
  const approved = { status: "approved", canDecide: false, decidedByUserId: "u-walter", decidedAt: now() } as const;

  test("on a card of several, one approved that never ran says so, with no buttons of its own", async () => {
    const never = merge({ ...approved, result: { ok: false, text: "", notRunAfter: "send" } });
    await show(<Card />, { state: withApprovals(never, send()) });
    inOrder("Merge PR #42", "Approved by you", "not run: the request before it wasn't approved", "Hold to approve");
    expect(pressable(/Merge PR #42/)).toBeNull();
  });

  test.each([
    ["alone", []],
    ["on a card of several", [send()]],
  ])("approved ahead, %s, it says when it runs, and Cancel asks before it withdraws it", async (_, others) => {
    const runAt = new Date(Date.now() + 86_400_000).toISOString();
    const ahead = merge({ ...approved, runAt, canCancel: true });
    const { state } = await show(<Card />, { state: withApprovals(ahead, ...others) });
    expect(words()).toContain("Scheduled for");
    await press("Cancel");
    expect(asked(state, "approvals.cancel")).toEqual([]);
    await press("Back");
    expect(asked(state, "approvals.cancel")).toEqual([]);
    await press("Cancel");
    await press("Cancel");
    expect(asked(state, "approvals.cancel").map((args) => args[1])).toEqual(["merge"]);
  });
});

describe("the request's details", () => {
  const Details = () => <ApprovalDetailsScreen id="merge" />;

  test("the values it runs with, the exact call, where it was asked, who decides and until when", async () => {
    await show(<Details />, { state: withApprovals(merge()) });
    inOrder("What Ada will do", "shop", "github_merge_pull_request(owner, repo, pull_number)", "Asked");
    inOrder("Who can decide", "Only João or an admin can decide.", "Valid until");
  });

  test("when its agent asks: a choice there is for the next requests, and approves nothing", async () => {
    const { state } = await show(<Details />, { state: withApprovals(merge()) });
    await press("Only what is risky");
    await press("Never ask");
    expect(asked(state, "agents.update").map((args) => args.slice(1))).toEqual([[ADA_ID, { approvalsLevel: "never" }]]);
    expect(state.approvals[0]?.status).toBe("pending");
  });

  test("only who administers may set it for every agent, and who can't edit the agent isn't offered it", async () => {
    const opened = async (as: (state: FakeState) => void) => {
      const state = withApprovals(merge());
      as(state);
      await show(<Details />, { state });
      if (!pressable("Only what is risky")) return "not offered";
      await press("Only what is risky");
      return pressable("For every agent in the workspace") ? "every agent" : "this agent";
    };
    expect(await opened(meAsAdmin)).toBe("every agent");
    expect(await opened((state) => meWithRole(state, ["manage_agents"]))).toBe("this agent");
    expect(await opened((state) => meWithRole(state, ["approve_actions"]))).toBe("not offered");
  });
});
