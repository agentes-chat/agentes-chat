import { afterEach, expect, test } from "bun:test";
import type { OrgSummary } from "@agenteschat/client";
import { fakeBillingService } from "../../../web/test/billing-service";
import { controls, seedState, show, words } from "../render";

const { DeletingNotice } = await import("../../src/features/chats/DeletingNotice");
const { DeleteWorkspaceScreen } = await import("../../src/features/settings/DeleteWorkspaceScreen");

let restore = () => {};
afterEach(() => restore());

/** Acme, their only workspace, where a billing service answers `plan`. */
const billed = (plan: unknown, org: Partial<OrgSummary> = { paysPlan: true }) => {
  restore();
  restore = fakeBillingService(plan);
  const state = seedState();
  state.authConfig = { ...state.authConfig, billingUrl: "https://billing.example.com" };
  Object.assign(state.me?.organizations[0] ?? {}, org);
  return state;
};
const said = () => words().replaceAll("\u00a0", " ");
const PAID = "Your plan is paid until Aug 20, 2027. Use it in another workspace.";
const RENEWS = "It goes on renewing: $360 on that date.";
const ON_WEB = "Cancel the renewal on the web.";
const renewing = { name: "Team", next: { on: "2027-08-20", amount: "$360" } };

test("deleting the only workspace tells its payer the plan goes on renewing, with nothing to press toward a payment", async () => {
  await show(<DeleteWorkspaceScreen />, { state: billed(renewing) });
  expect(said()).toContain(`${PAID} ${RENEWS}`);
  expect(said()).toContain(ON_WEB);
  expect(
    controls()
      .filter((c) => !c.endsWith("(off)"))
      .join(),
  ).not.toMatch(/renewal|billing/i);

  await show(<DeleteWorkspaceScreen />, { state: billed({ name: "Team", ends: "2027-08-20" }) });
  expect(said()).toContain(PAID);
  expect(said()).not.toContain("renew");
});

test("an owner who doesn't pay reads who the plan stays with; with no plan, or resetting, nothing of one", async () => {
  await show(<DeleteWorkspaceScreen />, { state: billed(renewing, {}) });
  expect(said()).toContain("Its plan stays with whoever pays for it.");
  const none = { standing: { state: "hold", reason: "payment" } } as Partial<OrgSummary>;
  await show(<DeleteWorkspaceScreen />, { state: billed(undefined, none) });
  expect(said()).not.toContain("plan");
  await show(<DeleteWorkspaceScreen reset />, { state: billed(renewing) });
  expect(said()).not.toContain(PAID);
});

test("the notice of a workspace being deleted says it too, to its payer", async () => {
  const deletion = {
    dueAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
    requestedAt: new Date().toISOString(),
    requestedBy: null,
  };
  await show(<DeletingNotice />, { state: billed(renewing, { paysPlan: true, deletion }) });
  expect(said()).toContain(`${PAID} ${RENEWS} ${ON_WEB}`);
});
