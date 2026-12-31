import { afterEach, expect, test } from "bun:test";
import type { OrgSummary } from "@agenteschat/client";
import { fakeBillingService } from "../../../web/test/billing-service";
import { asked, controls, press, seedState, settle, show, tell, type, words } from "../render";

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
const said = () => words().replace(/\s+/g, " ");
/** The plan's words are drawn unseen, their room kept. */
const unseen = () =>
  [...document.querySelectorAll('[aria-hidden="true"]')].some((el) => el.textContent?.includes("Your plan"));
const PAID = "Your plan is paid until Aug 20, 2027. Use it in another workspace.";
const RENEWS = "It goes on renewing: $360 on that date.";
const ON_WEB = "To cancel the renewal, use the web.";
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

  // Its last payment failed: deleting ends that plan.
  await show(<DeleteWorkspaceScreen />, { state: billed({ name: "Team", late: { until: "2027-08-20" } }) });
  expect(said()).toContain("Your plan's last payment didn't go through, so it ends with this workspace.");
  expect(said()).not.toMatch(/renew|another workspace/);
});

test("an owner who doesn't pay reads who the plan stays with; with no plan, or resetting, nothing of one", async () => {
  await show(<DeleteWorkspaceScreen />, { state: billed(renewing, {}) });
  expect(said()).toContain("Its plan stays with whoever pays for it.");
  for (const reason of ["payment", "unpaid", "ended"]) {
    await show(<DeleteWorkspaceScreen />, { state: billed(undefined, { standing: { state: "hold", reason } }) });
    expect(said()).not.toContain("plan");
  }
  await show(<DeleteWorkspaceScreen reset />, { state: billed(renewing) });
  expect(said()).not.toContain(PAID);
});

test("the request says that the plan stays when the screen did, and only then", async () => {
  /** What the request says of the plan, deleted from the screen as it shows. */
  const said = async (state: ReturnType<typeof seedState>) => {
    await show(<DeleteWorkspaceScreen />, { state });
    await press("Send code");
    await type("Code from the email", "482913");
    await press("Hold to delete", { hold: 800 });
    const sent = asked(state, "orgs.deleteWorkspace").at(-1)?.[1];
    expect(sent).toMatchObject({ code: "482913" });
    return (sent as { planStays?: true }).planStays;
  };
  expect(await said(billed(renewing))).toBe(true);
  expect(await said(billed(renewing, {}))).toBe(true);
  // Its last payment failed, its words not there yet, or no plan at all.
  expect(await said(billed({ name: "Team", late: { until: "2027-08-20" } }))).toBeUndefined();
  expect(await said(billed(new Promise(() => {})))).toBeUndefined();
  expect(await said(billed(undefined, { standing: { state: "hold", reason: "payment" } }))).toBeUndefined();
});

test("the notice of a workspace being deleted says it too, to its payer", async () => {
  const deletion = {
    dueAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
    requestedAt: new Date().toISOString(),
    requestedBy: null,
  };
  await show(<DeletingNotice />, { state: billed(renewing, { paysPlan: true, deletion }) });
  expect(said()).toContain(`${PAID} ${RENEWS} ${ON_WEB}`);
  expect(unseen()).toBe(false);

  // Until the billing service answers it waits unseen: never "goes on renewing" of a plan already canceled.
  const answer = globalThis.fetch;
  let answers = () => {};
  const waiting = new Promise<void>((done) => {
    answers = done;
  });
  const state = billed({ name: "Team", ends: "2027-08-20" }, { paysPlan: true, deletion });
  const says = globalThis.fetch;
  globalThis.fetch = (async (...asked: Parameters<typeof fetch>) => {
    await waiting;
    return says(...asked);
  }) as typeof fetch;
  await show(<DeletingNotice />, { state });
  expect(unseen()).toBe(true);
  // Android presses what is transparent.
  expect(document.querySelector('[aria-hidden="true"][data-untouchable]')).not.toBeNull();
  await tell(answers);
  await settle();
  expect(unseen()).toBe(false);
  expect(document.querySelector("[data-untouchable]")).toBeNull();
  expect(said()).not.toContain("renew");
  globalThis.fetch = answer;
});
