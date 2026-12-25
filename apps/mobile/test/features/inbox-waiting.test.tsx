import { describe, expect, test } from "bun:test";
import { type AppNotification, type Approval, keys } from "@agenteschat/client";
import type { QueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import {
  ADA_ID,
  ATLAS_ID,
  asked,
  controls,
  ENG_ID,
  ORG_ID,
  on,
  phone,
  press,
  seedState,
  settle,
  show,
  until,
  words,
} from "../render";
import { approval, notification } from "./fixtures";

const { ActivityScreen } = await import("../../src/features/activity/ActivityScreen");
const { SettingUpOrg } = await import("../../src/providers/org");

const LONG = "The supplier asked for the new address before Friday, or the order goes back. ".repeat(12).trim();

/** A request of an agent's on a card of its own, and the notification that says it waits. */
function asks(id: string, title: string, over: Partial<Approval> = {}): [Approval, AppNotification] {
  const agentId = over.agentId ?? ADA_ID;
  return [
    approval({ id, title, agentId, channelId: ENG_ID, messageId: `m-${id}`, why: `Why of ${id}.`, ...over }),
    notification({
      id: `n-${id}`,
      kind: "approval",
      waiting: true,
      source: { approvalId: id, channelId: ENG_ID },
      actors: [{ type: "agent", id: agentId }],
    }),
  ];
}
function inbox(...waiting: [Approval, AppNotification][]) {
  const state = seedState();
  state.approvals = waiting.map(([request]) => request);
  state.notifications = waiting.map(([, n]) => n);
  return state;
}

/** What waits, card by card as they stand: the why each one's says. */
const order = () => [...words().matchAll(/Why of (\w+)\./g)].map(([, id]) => id);

/** The server says something changed: the phone reads the inbox and the requests again. */
async function readAgain(client: QueryClient) {
  await act(async () => {
    for (const key of [keys.approvals(ORG_ID), keys.notifications(ORG_ID)])
      await client.invalidateQueries({ queryKey: key });
  });
  await settle();
}

describe("what waits on you, at the top of the inbox", () => {
  test("decided on its card, it says how it went and the next one takes its place", async () => {
    const state = inbox(asks("first", "Merge it"), asks("second", "Deploy it", { agentId: ATLAS_ID }));
    await show(<ActivityScreen />, { state });
    expect(order()).toEqual(["first", "second"]);
    const [stays] = on().getAllByText(/Why of second/);
    const [approve] = on().getAllByRole("button", { name: "Approve" });
    await press(approve as HTMLElement);
    expect(asked(state, "approvals.approve")).toHaveLength(1);
    // Its key says so before it goes, and nothing opened.
    expect(order()).toEqual(["first", "second"]);
    expect(phone.opened).toEqual([]);
    await until(() => expect(order()).toEqual(["second"]));
    expect(stays?.isConnected).toBe(true);
    // The last one answered, nothing waits.
    await press("Approve");
    await until(() => expect(words()).toContain("Nothing waiting for you"));
  });

  test("one that comes stands after the ones on screen, so none is approved in another's place", async () => {
    const state = inbox(asks("first", "Deploy it"));
    const { client } = await show(<ActivityScreen />, { state });
    // The newest leads the list, but not the cards under the finger.
    const [request, notice] = asks("newest", "Merge it");
    state.approvals = [request, ...state.approvals];
    state.notifications = [{ ...notice, updatedAt: new Date().toISOString() }, ...(state.notifications ?? [])];
    await readAgain(client);
    expect(order()).toEqual(["first", "newest"]);
  });

  test("a long reason is read in the request's tray first; down the page it is whole, and decided there", async () => {
    const state = inbox(asks("long", "Send it", { why: LONG }));
    await show(<ActivityScreen />, { state });
    await press("Read it");
    expect(phone.opened).toEqual(["/approval/long"]);
    await show(<ActivityScreen />, { state, params: { filter: "waiting" } });
    expect(words()).toContain(LONG);
    await press("Approve");
    expect(asked(state, "approvals.approve")).toHaveLength(1);
  });

  test("past the ones in sight the strip ends on the way to all of them, counted with those not read yet", async () => {
    const state = inbox(...["one", "two", "three"].map((id) => asks(id, id)));
    await show(<ActivityScreen />, { state });
    await press("See all, Waiting for you, 3");
    expect(phone.params).toEqual({ filter: "waiting" });
  });

  test("another workspace opens with none of the last one's requests, however long its own take", async () => {
    let enter = (_orgId: string) => {};
    function Workspaces() {
      const [orgId, setOrgId] = useState<string | null>(null);
      enter = setOrgId;
      return (
        <SettingUpOrg orgId={orgId}>
          <ActivityScreen />
        </SettingUpOrg>
      );
    }
    await show(<Workspaces />, {
      state: inbox(asks("theirs", "Merge it")),
      server: ({ notifications }) => {
        const list = notifications.list;
        notifications.list = (orgId, query) => (orgId === ORG_ID ? list(orgId, query) : new Promise(() => {}));
      },
    });
    expect(order()).toEqual(["theirs"]);
    await act(async () => enter("another"));
    await settle();
    expect(order()).toEqual([]);
  });

  test("down the page, several requests of one agent are decided at once over their cards", async () => {
    const state = inbox(
      asks("one", "Merge it"),
      asks("two", "Deploy it"),
      asks("other", "Send it", { agentId: ATLAS_ID }),
    );
    await show(<ActivityScreen />, { state, params: { filter: "waiting" } });
    expect(words()).toContain("2 requests from Ada");
    await press("Approve all");
    expect(asked(state, "approvals.decideMany")).toEqual([[ORG_ID, ["one", "two"], "approve"]]);
    await until(() => expect(order()).toEqual(["other"]));
    expect(controls().filter((name) => /all/i.test(name))).not.toContain("Approve all");
  });
});
