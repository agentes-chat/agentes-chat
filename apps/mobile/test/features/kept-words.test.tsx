import { expect, test } from "bun:test";
import { type ApiClient, type JoinRequest, type MissionReview, useSkills, type Widget } from "@agenteschat/client";
import type { ReactNode } from "react";
import { fakeDashboardsOf } from "../../../web/test/fake-api";
import { ADA_ID, asked, ENG_ID, type FakeState, field, ORG_ID, press, seedState, show, type } from "../render";
import { approval } from "./fixtures";

const { ApprovalSheet } = await import("../../src/features/approvals/ApprovalSheet");
const { WidgetScreen } = await import("../../src/features/dashboards/WidgetScreen");
const { JoinRequestsScreen } = await import("../../src/features/members/JoinRequestsScreen");
const { ReviewCardView } = await import("../../src/features/missions/cards");
const { RemindSheet } = await import("../../src/features/reminders/RemindSheet");
const { ReportProblemSheet } = await import("../../src/features/report/ReportProblemSheet");
const { SkillScreen } = await import("../../src/features/settings/SkillsScreen");
const { PromptForm } = await import("../../src/features/shared/PromptForm");
const { SheetHostProvider } = await import("../../src/features/shared/SheetHost");

const nina: JoinRequest = {
  id: "nina",
  name: "Nina",
  email: "nina@example.com",
  note: null,
  verified: true,
  link: null,
  createdAt: "2026-01-05T12:00:00.000Z",
  expiresAt: "2036-01-05T12:00:00.000Z",
};
const review = { id: "r1", missionId: "ms1", title: "The plan", summary: "", status: "pending" } as MissionReview;
const mission = { id: "ms1", agentId: ADA_ID, canAct: true } as never;
const nothing = () => {};
const WrittenSkill = () => {
  const mine = useSkills(ORG_ID).data?.find((skill) => skill.source === "manual");
  return mine ? <SkillScreen id={mine.id} /> : null;
};

/** Where words are typed, how a person gets to the field, its name, what sends them, and the call that takes them. */
const PLACES: [string, ReactNode, () => Promise<unknown>, string | RegExp, string | RegExp, string][] = [
  [
    "why an approval is declined",
    <ApprovalSheet key="" id="ask" refuse onClose={nothing} />,
    async () => {},
    /./,
    "Decline",
    "approvals.refuse",
  ],
  [
    "why a request to join is denied",
    <JoinRequestsScreen key="" />,
    () => press("Deny"),
    /^Deny/,
    "Deny",
    "joinRequests.deny",
  ],
  [
    "the note on a problem report",
    <ReportProblemSheet key="" place="settings" onClose={nothing} />,
    async () => {},
    /^What happened/,
    "Send",
    "system.sendProblemReport",
  ],
  [
    "a reminder",
    <RemindSheet key="" channelId={ENG_ID} threadId={null} />,
    async () => {},
    "Remind you of what?",
    /^In 1 hour/,
    "reminders.create",
  ],
  [
    "what to change in a mission's work",
    <ReviewCardView key="" review={review} mission={mission} />,
    () => press("Ask for changes"),
    /./,
    /^Send/,
    "missions.review",
  ],
  ["what Lodi should change in a skill", <WrittenSkill key="" />, async () => {}, "Ask Lodi", "Ask", "skills.propose"],
  [
    "what to change in a widget",
    <WidgetScreen key="" id="w1" />,
    async () => {},
    "Ask for a change",
    "Send",
    "dashboards.askWidgetChange",
  ],
];

/** The same skill each time a test opens its page: the server's made-up ones are new on every `show`. */
let skills: ApiClient["skills"] | undefined;
const calls: FakeState["calls"] = [];

const open = (ui: ReactNode, state: FakeState) =>
  show(<SheetHostProvider>{ui}</SheetHostProvider>, {
    state,
    server: (api) => {
      const boards = fakeDashboardsOf.get(api);
      boards?.addWidget(boards.addBoard({ id: "b1" }).id, { id: "w1", agentId: ADA_ID } as Partial<Widget>);
      skills ??= api.skills;
      api.skills = skills;
      const took = (method: string, answer: unknown) =>
        (async (...args: unknown[]) => {
          state.calls.push({ method, args } as never);
          return answer;
        }) as never;
      if (api.missions) api.missions.review = took("missions.review", review);
      api.reminders = { ...api.reminders, create: took("reminders.create", { id: "rem1" }) } as typeof api.reminders;
    },
  });

test.each(PLACES)(
  "%s: closed before it was sent, it is there on opening again, and gone once sent",
  async (_, ui, reach, name, send, method) => {
    calls.length = 0;
    const openAgain = async () => {
      const state = seedState({ calls, joinRequests: [nina], approvals: [approval({ id: "ask", agentId: ADA_ID })] });
      await open(ui, state);
      await reach();
      return state;
    };
    await openAgain();
    expect(field(name).value).toBe("");
    await type(name, "Not the blue one");
    const state = await openAgain();
    expect(field(name).value).toBe("Not the blue one");
    await press(send);
    expect(JSON.stringify(asked(state, method))).toContain("Not the blue one");
    await openAgain();
    expect(field(name).value).toBe("");
  },
);

test("an answer that didn't go is kept, and one name typed in a sheet never is", async () => {
  let goes = false;
  const answer = (keep?: string) => (
    <PromptForm title="Color?" placeholder="" submitLabel="Send" onSubmit={() => goes} {...(keep ? { keep } : {})} />
  );
  await show(answer("color"));
  await type("Color?", "Blue");
  await press("Send");
  await show(answer("color"));
  expect(field("Color?").value).toBe("Blue");
  goes = true;
  await press("Send");
  await show(answer("color"));
  expect(field("Color?").value).toBe("");
  await show(answer());
  await type("Color?", "Blue");
  await show(answer());
  expect(field("Color?").value).toBe("");
});
