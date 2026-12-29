import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fakeBillingService } from "../../../web/test/billing-service";
import { asked, controls, type FakeState, meWithRole, phone, press, seedState, show, words } from "../render";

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
    await press("Open plan and billing");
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

  test("opened by its address on the iPhone, it says nothing of a plan", async () => {
    Platform.OS = "ios";
    await show(<BillingScreen />, { state: billed({ name: "Team" }) });
    expect(words()).not.toContain("Team");
    expect(controls()).not.toContain("Open plan and billing");
    expect(phone.opened).toEqual([]);
  });
});
