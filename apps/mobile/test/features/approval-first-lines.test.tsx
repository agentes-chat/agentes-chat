import { describe, expect, test } from "bun:test";
import type { Approval } from "@agenteschat/client";
import { emailToReadFirst } from "../../../web/test/fakes/read-first-sample";
import { writtenWords } from "../../src/features/approvals/logic";
import { ADA_ID, ENG_ID, phone, press, pressable, seedState, show, words } from "../render";
import { approval } from "./fixtures";

const { ApprovalInline } = await import("../../src/features/chat/cards");
const { RequestCard } = await import("../../src/features/approvals/RequestCard");

const BODY = `Hi Priya,\n\nThe 40 chairs arrive in 6 working days.\n\n${"The catalog price drops 8% over 30 units. ".repeat(4)}`;
const post = (over: Partial<Approval> = {}) =>
  approval({
    ...{
      id: "post",
      agentId: ADA_ID,
      channelId: ENG_ID,
      messageId: "m1",
      why: "The report is ready.",
      canDecide: true,
    },
    ...{ tool: "post_message", params: { channel: "general", text: "The **October** report is in the Drive." } },
    ...over,
  });
/** An email that waits. `over`: one to read first, say. */
function email(over: Partial<Approval> = {}) {
  const state = seedState();
  const a = Object.assign(emailToReadFirst(state), { readFirst: false }, over);
  if (a.email) Object.assign(a.email, { subject: "Your order of October", body: BODY });
  return { state, a };
}
const card = (a: Approval, state = seedState()) =>
  show(<ApprovalInline approvalId={a.id} messageId={a.messageId ?? ""} />, {
    state: Object.assign(state, { approvals: [a] }),
  });

describe("what a request will send, on the card that decides it", () => {
  test("an email says its subject and how it starts, and Read all opens the whole of it", async () => {
    const { state, a } = email();
    await card(a, state);
    for (const said of ["Your order of October", "The 40 chairs arrive in 6 working days."])
      expect(words()).toContain(said);
    await press("Read all");
    expect(phone.opened).toEqual([`/approval/${a.id}`]);
  });

  test("a list keeps its items, and larger letters end it in Read all sooner", async () => {
    const text = "## October\n\n- The total adds the returns\n- The tests cover the month";
    expect(writtenWords(post({ params: { text } }))?.text).toBe(
      "October\n• The total adds the returns\n• The tests cover the month",
    );
    const state = Object.assign(seedState(), { approvals: [post({ params: { text } })] });
    const ui = <ApprovalInline approvalId="post" messageId="m1" />;
    await show(ui, { state });
    expect(pressable("Read all")).toBeNull();
    await show(ui, { state, fontScale: 2 });
    expect(pressable("Read all")).not.toBeNull();
  });

  test("a short post shows whole, as it will read, with nothing more to open", async () => {
    await card(post());
    expect(words()).toContain("The October report is in the Drive.");
    expect(pressable("Read all")).toBeNull();
  });

  test("one to read first shows none of its words: its key opens it", async () => {
    const { state, a } = email({ readFirst: true });
    await card(a, state);
    for (const hidden of ["Your order of October", "40 chairs arrive"]) expect(words()).not.toContain(hidden);
    expect(pressable("Read it")).not.toBeNull();
  });

  test("in the inbox a strip too short for the text opens it instead of approving it unseen", async () => {
    const { state, a } = email({ why: "He asked for it." });
    state.approvals = [a];
    await show(<RequestCard approval={a} width={330} />, { state });
    expect(pressable("Approve")).toBeNull();
    await press("Read it");
    expect(phone.opened).toEqual([`/approval/${a.id}`]);
    // With the room of a column, its first lines show and it is approved there.
    await show(<RequestCard approval={a} />, { state });
    expect(words()).toContain("The 40 chairs arrive in 6 working days.");
    expect(pressable("Approve")).not.toBeNull();
  });
});

test("an action that writes no text has no words to show", () => {
  expect(writtenWords(post({ tool: "merge", params: { pull_number: 42 } }))).toBeNull();
});
