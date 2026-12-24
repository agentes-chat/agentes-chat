import { afterEach, expect, test } from "bun:test";
import type { BrowserOffer, BrowserPlan } from "@agenteschat/adapters/browser-device";
import { eq, schema } from "@agenteschat/db";
import { browserFixture } from "./browser-fixture";
import type { TestServer } from "./harness";

let t: TestServer;
afterEach(async () => {
  await t.close();
});
async function setup(agents?: string[], options?: Parameters<typeof browserFixture>[1]) {
  const fixture = await browserFixture(agents, options);
  ({ t } = fixture);
  // It says how it takes work before the first command.
  await fixture.poll();
  return fixture;
}
const planOf = (offer?: BrowserOffer) => offer?.command as BrowserPlan;

test("several agents work in the browser at once, each getting its own answer in whatever order they come", async () => {
  const { agentIds, working, poll, answer } = await setup(["Mel", "Nina"]);
  const agents = await Promise.all(agentIds.map((id) => working(id)));
  const results = agents.map(({ invoke }, i) =>
    invoke({ steps: [{ action: "fill", on: `Field ${i}`, text: `${i}` }], tab: "shared" }),
  );
  const offers: BrowserOffer[] = [];
  while (offers.length < agentIds.length) offers.push(...(await poll({ wait: true })).offers);
  expect(offers.map((o) => o.agentId).sort()).toEqual([...agentIds].sort());
  for (const offer of offers.reverse()) {
    const [step] = planOf(offer).steps;
    expect((await answer(offer.id, { ok: true, text: `Filled ${step?.text}` })).status).toBe(204);
  }
  const said = await Promise.all(results);
  for (const [i, r] of said.entries()) {
    if (r.type !== "result") throw new Error(r.type);
    expect(r.output.content).toContain(`Filled ${i}`);
  }
}, 30_000);

test("a step a person decides becomes their card, and the approval goes on from that step", async () => {
  const { working, poll, answer, agentId, extension } = await setup();
  const { ctx, invoke } = await working();
  // Even an agent told to never ask: this is the person's own session and money.
  await t.db.update(schema.agents).set({ approvalsLevel: "never" }).where(eq(schema.agents.id, agentId));
  const steps = [
    { action: "fill", on: "Name", text: "Ada" },
    { action: "click", on: "Pay now" },
    { action: "wait", text: "Thank you" },
  ];
  const asked = invoke({ steps, tab: "shop" });
  const [offer] = (await poll({ wait: true })).offers;
  if (!offer) throw new Error("no work");
  const hold = { id: "h1", risk: "payment", site: "https://shop.example.com", target: "Pay now", step: 1, tab: "shop" };
  expect((await answer(offer.id, { ok: false, text: "1. Filled “Name”.", hold })).status).toBe(204);
  expect((await asked).type).toBe("approval");
  const cards = () => t.db.select().from(schema.approvals);
  const [card] = await cards();
  expect(card).toMatchObject({ status: "pending", title: "Pay or commit money: “Pay now”" });
  expect(card?.detail).toContain("https://shop.example.com");

  expect((await extension(`chat/${agentId}/decide`, { approvalId: card?.id, decision: "approve" })).status).toBe(200);
  const [approval] = await cards();
  if (!approval) throw new Error("no approval");
  await t.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, ctx.runId));
  const resumed = t.engine.tools.executeApproved(ctx, approval);
  const [next] = (await poll({ wait: true })).offers;
  if (!next) throw new Error("the approval sent nothing");
  expect(planOf(next)).toEqual({
    action: "plan",
    tab: "shop",
    resume: "h1",
    steps: [{ action: "wait", text: "Thank you" }],
  });
  await answer(next.id, { ok: true, text: "Paid" });
  expect(await resumed).toMatchObject({ isError: false });
}, 30_000);

test("a plan called off is one the extension hears about, so it stops between two steps", async () => {
  const { working, poll, answer } = await setup();
  const { invoke } = await working();
  const stop = new AbortController();
  const asked = invoke({ action: "read", tab: "shop" }, stop.signal);
  const [offer] = (await poll({ wait: true })).offers;
  if (!offer) throw new Error("no work");
  const listening = poll({ wait: true, running: [offer.id] });
  stop.abort();
  expect((await listening).ended).toEqual([offer.id]);
  expect((await answer(offer.id, { ok: true, text: "Late" })).status).toBe(409);
  await asked;
}, 30_000);

test("an extension from before plans gets the same steps one command at a time", async () => {
  const { working, poll, answer, extension, agentIds } = await setup(["Mel"]);
  await poll({ protocol: 1 });
  const [dev, mel] = await Promise.all(agentIds.map((id) => working(id)));
  const steps = [
    { action: "click", on: "Save" },
    { action: "press", on: "Search", key: "Enter" },
  ];
  const asked = dev?.invoke({ steps, tab: "shop" });
  const page = (label: string) =>
    JSON.stringify({ controls: [{ ref: `r-${label}`, kind: "button", label }], text: "" });
  const did: unknown[] = [];
  const serve = async (text: string) => {
    const { offers } = await poll({ wait: true, protocol: 1 });
    const [offer] = offers;
    if (!offer) throw new Error("no work");
    did.push(offer.command);
    // Another agent's command waits for its turn: that extension would refuse it.
    expect((await poll({ protocol: 1 })).offers).toEqual([]);
    expect((await extension("begin", { id: offer.id })).status).toBe(200);
    expect((await answer(offer.id, { ok: true, text })).status).toBe(204);
  };
  await serve(page("Save"));
  await serve("Clicked.");
  await serve(page("Search"));
  await serve("Key sent.");
  await serve(page("After"));
  const result = await asked;
  if (result?.type !== "result") throw new Error("no result");
  expect(result.output.isError).toBe(false);
  expect(result.output.content).toContain("After");
  expect(did).toEqual([
    { action: "read", tab: "shop" },
    { action: "click", tab: "shop", ref: "r-Save" },
    { action: "read", tab: "shop" },
    { action: "press", tab: "shop", ref: "r-Search", key: "Enter" },
    { action: "read", tab: "shop" },
  ]);
  const both = [dev?.invoke({ action: "tabs" }), mel?.invoke({ action: "tabs" })];
  await serve("[]");
  await serve("[]");
  await Promise.all(both);
}, 30_000);

test("with two browsers paired, work goes to the one the request was sent from", async () => {
  const { t: server, working, poll, answer, owner, api, agentId } = await setup();
  const made = await owner(`${api}/devices/browsers`, { json: { agentIds: [agentId] } });
  const { code } = (await made.json()) as { code: string };
  const pairing = {
    method: "POST",
    headers: { "content-type": "application/json", origin: "chrome-extension://other" },
  };
  const paired = await server.app.request("/api/browser-devices/pair", {
    ...pairing,
    body: JSON.stringify({ code, name: "Laptop" }),
  });
  expect(paired.status).toBe(200);
  const { invoke } = await working();
  const read = invoke({ action: "read", tab: "shop" });
  const [offer] = (await poll({ wait: true })).offers;
  if (!offer) throw new Error("the other browser got the work");
  await answer(offer.id, { ok: true, text: "Orders" });
  const result = await read;
  if (result.type !== "result") throw new Error(result.type);
  expect(result.output.content).toContain("Orders");
}, 30_000);

test("asked beside a page, the agent has it in front of it before it thinks", async () => {
  const { t: server, say, poll, answer } = await setup();
  await say("Fill it in", { pages: [{ url: "https://shop.example.com/new", title: "New product", tab: "shop" }] });
  const thinking = server.drain();
  const [offer] = (await poll({ wait: true })).offers;
  if (!offer) throw new Error("nobody read the page");
  expect(planOf(offer).steps).toEqual([{ action: "read", tab: "shop" }]);
  await answer(offer.id, { ok: true, text: "Controls:\ne1 textbox “Product name”" });
  await thinking;
  expect(JSON.stringify(server.provider.calls.at(-1))).toContain("Product name");
}, 30_000);

test("a step with a list of names reaches the browser as all its clicks, and too many are refused", async () => {
  const { working, poll, answer } = await setup();
  const { invoke } = await working();
  const asked = invoke({ tab: "beat", steps: [{ action: "click", on: "Kick, step {1,5-6}" }] });
  const [offer] = (await poll({ wait: true })).offers;
  if (!offer) throw new Error("no work");
  expect(planOf(offer).steps.map((s) => s.on)).toEqual(["Kick, step 1", "Kick, step 5", "Kick, step 6"]);
  await answer(offer.id, { ok: true, text: "Done" });
  await asked;
  const refused = await invoke({ tab: "beat", steps: [{ action: "click", on: "Kick, step {1-900}" }] });
  expect(refused).toMatchObject({ type: "result", output: { isError: true } });
}, 30_000);

test("a control named in other words is found by meaning, and the plan goes on without the agent", async () => {
  const picks: Record<string, string> = { "Save the product": "e2" };
  const { working, poll, answer } = await setup([], {
    judge: (kind, id, state) => {
      if (kind !== "screen_target") return undefined;
      // What a field holds is the person's: only names leave.
      expect(JSON.stringify(state)).not.toContain("Vaso");
      const pick = picks[String(state.target)];
      return id === "which" ? (pick ?? "none") : id === "present" && pick ? 1 : 0;
    },
  });
  const { invoke } = await working();
  const steps: BrowserPlan["steps"] = [
    { action: "fill", on: "Nome", text: "Vaso" },
    { action: "click", on: "Save the product" },
    { action: "click", on: "Fly to the moon" },
    { action: "wait", text: "Salvo" },
  ];
  const asked = invoke({ steps, tab: "shop" });
  const next = async () => {
    const [offer] = (await poll({ wait: true })).offers;
    if (!offer) throw new Error("no work");
    return { id: offer.id, plan: planOf(offer) };
  };
  const miss = (step: number) => ({
    step,
    tab: "shop",
    url: "https://shop.example.com/new",
    controls: 'e1 text "Nome" = "Vaso"\ne2 button "Salvar produto"\ne3 button "Sair"',
  });
  const first = await next();
  expect(first.plan.ask).toBe(true);
  await answer(first.id, { ok: false, text: "Filled “Nome”.", miss: miss(1) });
  const second = await next();
  expect(second.plan.steps).toEqual([{ action: "click", ref: "e2" }, ...steps.slice(2)]);
  // Nothing there is what the next one names: the page is waited for as long as ever, and says so itself.
  await answer(second.id, { ok: false, text: "Clicked “Salvar produto”.", miss: miss(1) });
  const third = await next();
  expect(third.plan).toMatchObject({ tab: "shop", steps: steps.slice(2) });
  expect(third.plan.ask).toBeFalsy();
  await answer(third.id, { ok: false, text: "No control is named “Fly to the moon”." });
  const result = await asked;
  if (result.type !== "result") throw new Error(result.type);
  expect(result.output.isError).toBe(true);
  for (const words of ["Filled “Nome”.", "“Save the product” is", "Clicked “Salvar produto”.", "Fly to the moon"])
    expect(result.output.content).toContain(words);
}, 30_000);
