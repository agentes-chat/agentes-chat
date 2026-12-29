import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { OrgStanding } from "@agenteschat/client";
import { focusManager } from "@tanstack/react-query";
import { fakeBillingService } from "../../../web/test/billing-service";
import { asked, controls, type FakeState, meWithRole, on, phone, press, seedState, show, words } from "../render";

const { Platform } = await import("react-native");
const { BillingScreen } = await import("../../src/features/settings/BillingScreen");
const { WorkspaceScreen } = await import("../../src/features/settings/WorkspaceScreen");

const os = Platform.OS;
let restore = () => {};
beforeEach(() => {
  Platform.OS = "android";
});
afterEach(() => {
  Platform.OS = os;
  focusManager.setFocused(undefined);
  restore();
});

/** Acme where a billing service runs and answers with `plan`. */
const billed = (plan?: unknown, state: FakeState = seedState()) => {
  restore();
  restore = fakeBillingService(plan);
  state.authConfig = { ...state.authConfig, billingUrl: "https://billing.example.com" };
  state.limits = {
    members: { used: 6, limit: 10, payer: { you: true, name: null } },
    storage: { usedBytes: 0, limitBytes: null, ownStorage: false },
    uploads: { usedBytes24h: 0, limitBytesPerDay: null },
  };
  return state;
};

describe("Plan and billing on the phone (ADR 0079)", () => {
  test("its line in the settings: for who manages billing where a billing service runs, never on the iPhone", async () => {
    await show(<WorkspaceScreen />, { state: billed() });
    expect(words()).toContain("Plan and billing");
    await show(<WorkspaceScreen />, { state: seedState() });
    expect(words()).not.toContain("Plan and billing");
    const member = billed();
    meWithRole(member, []);
    await show(<WorkspaceScreen />, { state: member });
    expect(words()).not.toContain("Plan and billing");
    Platform.OS = "ios";
    await show(<WorkspaceScreen />, { state: billed() });
    expect(words()).not.toContain("Plan and billing");
  });

  test("the plan, the next charge and people against it, then the billing service, opened signed in", async () => {
    const state = billed({ name: "Team", period: "month", next: { on: "2027-01-12", amount: "$49" } });
    await show(<BillingScreen />, { state });
    for (const said of ["Team, monthly", "Next charge", "$49 on Jan 12, 2027", "6 of 10"])
      expect(words()).toContain(said);
    await press("Open billing page");
    expect(asked(state, "orgs.billingLink").length).toBe(1);
  });

  test("a late payment leads it with its button; no answer leaves the rest", async () => {
    const state = billed({ name: "Team", late: { until: "2027-01-19" } });
    await show(<BillingScreen />, { state });
    expect(words()).toContain("The last payment didn't go through.");
    await press("Update payment");
    expect(asked(state, "orgs.billingLink").length).toBe(1);
    await show(<BillingScreen />, { state: billed(null) });
    expect(words()).not.toContain("Next charge");
    expect(words()).toContain("6 of 10");
  });

  test("held for its plan, the page says the hold, with its button for whoever pays; anyone else reads who can", async () => {
    const held = (reason: string, payer: { you: boolean; name: string | null } | null) => {
      const state = billed({ name: "Team", late: {} });
      const org = state.me?.organizations[0];
      if (org) org.standing = { state: "hold", reason } as OrgStanding;
      if (state.limits) state.limits.members.payer = payer;
      return state;
    };
    const unpaid = held("unpaid", { you: true, name: null });
    await show(<BillingScreen />, { state: unpaid });
    expect(words()).toContain("payment didn't go through, and its agents stopped.");
    expect(words()).not.toContain("The last payment");
    await press("Update payment");
    expect(asked(unpaid, "orgs.billingLink").length).toBe(1);
    await show(<BillingScreen />, { state: held("unpaid", { you: false, name: "Ana" }) });
    expect(words()).toContain("Ana pays for this workspace and can update it.");
    expect(controls()).not.toContain("Update payment");
    // Nobody pays any more: whoever manages billing may.
    await show(<BillingScreen />, { state: held("ended", null) });
    expect(controls()).toContain("Subscribe again");
  });

  test("paid on the billing page, the late payment is gone once the app is in front again", async () => {
    await show(<BillingScreen />, { state: billed({ name: "Team", late: {} }) });
    await press("Update payment");
    restore();
    restore = fakeBillingService({ name: "Team", next: { on: "2027-02-12" } });
    // The app behind the browser, then back (`bindFocusToAppState`).
    focusManager.setFocused(false);
    expect(words()).toContain("The last payment");
    focusManager.setFocused(true);
    await on().findByText("Next charge");
    expect(words()).not.toContain("The last payment");
  });

  test("opened by its address on the iPhone, it says nothing of a plan", async () => {
    Platform.OS = "ios";
    await show(<BillingScreen />, { state: billed({ name: "Team" }) });
    expect(words()).not.toContain("Team");
    expect(controls()).not.toContain("Open billing page");
    expect(phone.opened).toEqual([]);
  });
});
