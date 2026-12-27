import { expect, test } from "bun:test";
import type { Issue, UnreadTask } from "@agenteschat/client";
import { controls, ORG_ID, on, phone, press, seedState, show, words } from "../render";

const { IssuesScreen } = await import("../../src/features/issues/IssuesScreen");
const { IssueScreen } = await import("../../src/features/issues/IssueScreen");

/** The tasks list, or #131's screen, with two replies I haven't read in #131's conversation. */
async function open(over: Partial<Issue> = {}, counts: Partial<UnreadTask> = {}, screen = <IssuesScreen />) {
  await show(screen, {
    state: seedState(),
    server: (api) => {
      const { list, get } = api.issues;
      const changed = (i: Issue) => (i.number === 131 ? { ...i, title: "Fix the login", ...over } : i);
      api.issues.list = async (...args) => (await list(...args)).map(changed);
      api.issues.get = async (...args) => changed(await get(...args));
      if (api.reads)
        api.reads.unreadTasks = async () => {
          const { id } = await get(ORG_ID, 131);
          return [{ issueId: id, number: 131, title: "Fix the login", unread: 2, mentions: 0, ...counts }];
        };
    },
  });
}
const row = () => controls().filter((name) => name.startsWith("Fix the login"));
const NOT_SHOWN = "Unread, not shown below";

test("a task with replies I haven't read says so on its own row in the list, mentions of me too", async () => {
  await open();
  expect(row()).toHaveLength(1);
  expect(row()[0]).toMatch(/, 2 unread messages$/);
  expect(words()).not.toContain(NOT_SHOWN);
  await open({}, { mentions: 1 });
  expect(row()[0]).toMatch(/, 2 unread messages, 1 mention/);
});

test("one the list leaves out (canceled) comes first under its own header, and so does one no list has", async () => {
  await open({ status: "canceled" });
  expect(words()).toMatch(new RegExp(`${NOT_SHOWN}.*Fix the login.*In review`, "s"));
  expect(row()).toHaveLength(1);
  expect(row()[0]).toMatch(/, 2 unread messages$/);
  // Nothing is known of it but its number.
  await open({}, { issueId: "archived", number: 7 });
  expect(words()).toMatch(new RegExp(`${NOT_SHOWN}.*#7 · 2 unread messages.*In review`, "s"));
  await press("Fix the login, 2 unread messages");
  expect(phone.opened.at(-1)).toBe("/issues/7");
});

test("the conversation's row on a task's screen says what is unread there instead of the total", async () => {
  const conversation = {
    channelId: "c-131",
    rootId: "m-131",
    count: 5,
    lastAt: new Date().toISOString(),
    participants: [],
    working: false,
  };
  await open({ conversation }, {}, <IssueScreen number={131} />);
  on().getByText("2 unread messages");
  expect(words()).not.toContain("5 messages");
});
