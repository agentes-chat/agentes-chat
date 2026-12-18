import { afterEach, expect, test } from "bun:test";
import { and, countQueries, eq, schema } from "@agenteschat/db";
import { issuedBy } from "@agenteschat/db/testing";
import { type ModelRequest, ProviderError, systemText } from "@agenteschat/providers";
import {
  addChannelMember,
  createRoutineScriptToolSource,
  createWebToolSource,
  drainOutbox,
  firingMode,
  getRoutineScript,
  getRoutineView,
  listRoutineRuns,
  namedTools,
  PROMOTE_AFTER,
  PROPOSE_SCRIPT_TOOL,
  queueRoutineRun,
  RETIRE_AFTER_FAILURES,
  type RoutineInput,
  runAuthorityById,
  SCRIPT_ASK_AGAIN,
  SCRIPT_ASK_RETRY,
  saveScript,
  toolsForRun,
  undoRoutineScript,
  updateRoutine,
} from "../src";
import type { RunAuthority } from "../src/authority";
import type { createFakeJudge } from "../src/judge";
import { firingsPerWeek } from "../src/routine-scripts/store";
import { REFUSALS, scriptAnswerAllows, toolKind } from "../src/tools/run-policy";
import type { ToolContext } from "../src/tools/types";
import { addMember, type Fixture, setup } from "./fixtures";
import {
  channelRoutine,
  messagesIn,
  notificationsOf,
  routineDeps,
  routineRow,
  routineRunRow,
} from "./routine-fixtures";

/**
 * ADR 0317: a routine's agent writes the routine's work as a script, tried at once with its message held back; it
 * proves itself beside the agent in shadow, then does the scheduled firings alone, handing the agent what it can't
 * decide, and retires when it disagrees, keeps failing or its routine changes.
 */

const DAY = 86_400_000;
const url = "https://loja.example.com/pro";
const priced = (price: string) => `<p>Plano Pro mensal: R$ ${price}</p>`;

/** What an agent would write for "say when the Pro plan's price changes". */
const SCRIPT = `export default async function ({ tools, state, report, silent, escalate }) {
  const page = await tools.web_fetch({ url: "${url}" });
  const found = /R\\$ ([\\d.,]+)/.exec(page.text);
  if (!found) return escalate("O preço sumiu da página.", { page: page.text.slice(0, 300) });
  const before = state.price;
  state.price = found[1];
  if (before === found[1]) return silent("Ainda R$ " + found[1]);
  return report("O plano Pro agora custa R$ " + found[1] + (before ? " (antes R$ " + before + ")" : "") + ".");
}`;

/** A script whose message is the agent's own words: "Preço do Pro hoje: R$ 100,00." */
const TODAY_SCRIPT = `export default async function ({ tools, report }) {
  const page = await tools.web_fetch({ url: "${url}" });
  return report("Preço do Pro hoje: R$ " + /R\\$ ([\\d.,]+)/.exec(page.text)[1] + ".");
}`;

/** The JSON answer's script: it reads the whole answer, whatever its length. */
const JSON_SCRIPT = `export default async function ({ tools, report }) {
  const { price } = (await tools.web_fetch({ url: "${url}" })).json();
  return report("O plano Pro custa R$ " + price + ".");
}`;

/** The question a firing's run reads once its work is done (ADR 0317 §1). */
const ASKED = "# A script for this routine";

/** What the agent does in the next firing. */
interface Plan {
  /** The scripts it proposes, one per call, in order. */
  propose?: string[];
  /** The scripts it proposes when asked after the firing's work; none: it says why not. */
  answer?: string[];
  /** The question's turn fails at its provider (after this many proposals: none, at its first call). */
  answerFails?: boolean;
  answerFailsAfter?: number;
  /** Asked, it hands this off, on every turn, instead of answering. */
  answerHandsOff?: string;
  /** Its own report; none: it finds nothing new. */
  news?: string;
  /** It hands its report off with `wake_me`: a note to itself, to act in the conversation. */
  wake?: boolean;
  /** It hands its report off first, then proposes its scripts. */
  reportFirst?: boolean;
}

let f: Fixture;
let plan: Plan = {};
/** What the judge answers when asked whether the script's report says what the agent's did (default: no). */
let judged: number | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
  plan = {};
  judged = undefined;
});

const isRoutine = (req: ModelRequest) => (req.tools ?? []).some((t) => t.name === "hand_off");
const proposalsIn = (req: ModelRequest) =>
  JSON.stringify(req.messages).split(`"name":"${PROPOSE_SCRIPT_TOOL}"`).length - 1;
const routineCalls = () => f.provider.calls.filter((c) => isRoutine(c.request));
/** Everything the last routine turn read: its system prompt and its messages. */
const lastRead = () => {
  const req = routineCalls().at(-1)?.request;
  return req ? `${systemText(req.system)}\n${JSON.stringify(req.messages)}` : "";
};
const lastTools = () =>
  routineCalls()
    .at(-1)
    ?.request.tools?.map((t) => t.name) ?? [];
/** The judge's comparisons of a script's report with its agent's. */
const reportJudgments = () =>
  (f.context.judge as ReturnType<typeof createFakeJudge>).calls.filter((c) => c.kind === "routine_script_report");

async function scripted(input: Partial<RoutineInput> = {}, allowed = true) {
  /** The page the routine reads; `during` runs while a read waits on it. */
  const page: { body: string; fail: boolean; type: string; during?: () => Promise<unknown> } = {
    body: priced("100,00"),
    fail: false,
    type: "text/html",
  };
  f = await setup({
    handOff: true,
    routineScripts: true,
    judge: (kind, id) => (kind === "routine_script_report" && id === "same" ? judged : undefined),
    toolSources: [
      createWebToolSource({
        resolveHost: async () => ["93.184.216.34"],
        fetch: async (address) => {
          if (String(address) !== url) throw new Error("unexpected URL");
          if (page.fail) throw new Error("connection reset");
          await page.during?.();
          return new Response(page.body, { headers: { "Content-Type": page.type } });
        },
      }),
    ],
    reply(req) {
      if (!isRoutine(req)) return { chunks: ["OK"] };
      const propose = (code: string) => ({
        chunks: [],
        toolUses: [{ name: PROPOSE_SCRIPT_TOOL, input: { code, summary: "Avisa quando o preço do plano Pro muda." } }],
      });
      if (JSON.stringify(req.messages).includes(ASKED)) {
        if (plan.answerFails && proposalsIn(req) >= (plan.answerFailsAfter ?? 0))
          return new ProviderError("the model refused the request", false, 400);
        if (plan.answerHandsOff)
          return { chunks: [], toolUses: [{ name: "hand_off", input: { message: plan.answerHandsOff } }] };
        const code = plan.answer?.[proposalsIn(req)];
        if (code !== undefined) return propose(code);
        return { chunks: [proposalsIn(req) > 0 ? "Escrevi o script." : "Sem script: cada disparo pede julgamento."] };
      }
      const handOff = (message: string) => ({
        chunks: [],
        toolUses: [{ name: "hand_off", input: { message, ...(plan.wake ? { wake_me: true } : {}) } }],
      });
      const posted = /Posted\.|Handed off:/.test(JSON.stringify(req.messages));
      if (plan.reportFirst && plan.news && !posted) return handOff(plan.news);
      if (posted && !plan.reportFirst) return { chunks: ["Feito."] };
      const code = plan.propose?.[proposalsIn(req)];
      if (code !== undefined) return propose(code);
      if (posted) return { chunks: ["Feito."] };
      if (plan.news) return handOff(plan.news);
      return { chunks: ["Nada novo."] };
    },
  });
  const routine = await channelRoutine(f, {
    name: "Preço do Pro",
    prompt: "Veja o preço do plano Pro e avise quando mudar.",
    ...input,
  });
  // Off by default while habits are tried out (ADR 0317 §5): a person turned them on.
  if (allowed)
    await f.db.update(schema.routines).set({ scriptsAllowed: true }).where(eq(schema.routines.id, routine.id));
  let slot = 0;
  /** One scheduled firing (each a minute after the last, all in the past hour), run to its end. */
  const fire = async () => {
    const at = new Date(Date.now() - 3_600_000 + ++slot * 60_000);
    const queued = await queueRoutineRun({ db: f.db }, await routineRow(f, routine.id), at, "schedule");
    if (!queued) throw new Error("slot taken");
    await drainOutbox(f.db, f.handlers);
    return routineRunRow(f, queued.id);
  };
  const script = async () =>
    (await f.db.select().from(schema.routineScripts).orderBy(schema.routineScripts.createdAt)).at(-1);
  /** The firing that writes the script (the agent reports too), as the first of a routine. */
  const write = async () => {
    plan = { propose: [SCRIPT], news: "O plano Pro custa R$ 100,00." };
    const run = await fire();
    plan = {};
    return run;
  };
  /** Written, then made active as if it had agreed in shadow. */
  const promoted = async () => {
    await write();
    await f.db
      .update(schema.routineScripts)
      .set({ status: "active", agreements: PROMOTE_AFTER, promotedAt: new Date() });
  };
  return { routine, page, fire, script, write, promoted };
}

test("a script is tried with its message held back, proves itself in shadow, then fires with no AI", async () => {
  const s = await scripted();
  const first = await s.write();
  expect(first.status).toBe("reported");
  expect(first.script).toBeNull();
  const told = lastRead();
  expect(told).toContain("Trial: It would have posted:");
  // What the script made of what it read reaches the agent as outside text, never as words of ours.
  expect(told).toContain(
    'It would have posted:\\n<external_data source=\\"script message\\">\\nO plano Pro agora custa R$ 100,00.\\n</external_data>',
  );
  expect(told).toContain("Calls: web_fetch.");
  // The trial's message was held back: the channel has the agent's own report only.
  expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual(["O plano Pro custa R$ 100,00."]);
  expect(await s.script()).toMatchObject({
    status: "shadow",
    agentId: f.agent.id,
    tools: ["web_fetch"],
    state: { price: "100,00" },
    agreements: 0,
    sourceRunId: first.agentRunId,
  });

  // In shadow the agent does each firing as always, the script beside it: nothing of it reaches the agent.
  for (let i = 1; i <= PROMOTE_AFTER; i++) {
    const run = await s.fire();
    expect(run.status).toBe("silent");
    expect(run.script).toMatchObject({ mode: "shadow", outcome: "silent", calls: 1, verdict: "agreed" });
    expect(lastRead()).not.toContain("# Your script");
    expect(lastRead()).not.toContain("# A script for this routine");
    expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  }
  const active = await s.script();
  expect(active).toMatchObject({ status: "active", agreements: PROMOTE_AFTER });
  expect(active?.promotedAt).toBeInstanceOf(Date);

  // Active: a firing with nothing new is the script's alone, its note the record.
  const turns = routineCalls().length;
  const quiet = await s.fire();
  expect(quiet).toMatchObject({ status: "silent", summary: "Ainda R$ 100,00" });
  expect(quiet.script).toMatchObject({ mode: "active", outcome: "silent", calls: 1 });
  // News: its report goes out through hand_off, as the agent's would.
  s.page.body = priced("120,00");
  const news = await s.fire();
  expect(news.status).toBe("reported");
  expect(news.script).toMatchObject({ mode: "active", outcome: "report", calls: 1 });
  expect(news.script).not.toHaveProperty("message");
  expect(routineCalls().length).toBe(turns);
  const [post] = await messagesIn(f, f.general.id);
  expect(post?.authorAgentId).toBe(f.agent.id);
  expect(post?.body).toContain("O plano Pro agora custa R$ 120,00 (antes R$ 100,00).");
  expect(post?.id).toBe(news.messageId ?? "");
  expect(await s.script()).toMatchObject({ status: "active", finished: 2, escalated: 0, state: { price: "120,00" } });

  // Its creator was told once, and the routine and its runs say it.
  const notices = await notificationsOf(f, "routine_script");
  expect(notices.map((n) => [n.userId, n.latest.title, n.latest.text])).toEqual([
    [f.owner.id, "Preço do Pro", "Avisa quando o preço do plano Pro muda."],
  ]);
  const view = await getRoutineView(f.db, f.owner.id, f.org.id, s.routine.id);
  expect(view.script).toMatchObject({
    status: "active",
    summary: "Avisa quando o preço do plano Pro muda.",
    agreements: PROMOTE_AFTER,
    needed: PROMOTE_AFTER,
    finished: 2,
    escalated: 0,
    retired: null,
  });
  const runs = await listRoutineRuns(f.db, f.owner.id, f.org.id, s.routine.id);
  expect(runs.map((r) => r.script ?? null)).toEqual([
    { mode: "active", outcome: "report" },
    { mode: "active", outcome: "silent" },
    ...Array.from({ length: PROMOTE_AFTER }, () => ({ mode: "shadow", outcome: "silent", verdict: "agreed" }) as const),
    null,
  ]);
});

test("once a firing's work is done its agent is asked, in a turn of its own, whether a script can do it", async () => {
  const s = await scripted();
  const first = await s.fire();
  // The firing's record is its own work: what it answered about a script is no part of it.
  expect(first).toMatchObject({ status: "silent", summary: "Nada novo." });
  const [work, asked] = routineCalls();
  expect(routineCalls()).toHaveLength(2);
  expect(JSON.stringify(work?.request.messages)).not.toContain(ASKED);
  expect(systemText(work?.request.system ?? "")).not.toContain(ASKED);
  // The same conversation goes on: what it just did, then the question.
  const followed = JSON.stringify(asked?.request.messages);
  expect(followed).toContain("Nada novo.");
  expect(followed).toContain(ASKED);
  expect(followed).toContain("kept as its trial leaves it");
  // A script stays silent only over what it read: what it can't read or find it hands back, never "nothing new".
  expect(asked?.request.tools?.find((t) => t.name === PROPOSE_SCRIPT_TOOL)?.description).toContain(
    "silent() tells the people nothing changed, so only after reading what it needed: when it can't read or find what it looks for (a field missing, an answer of another shape), it escalates.",
  );
  expect((await routineRow(f, s.routine.id)).scriptAskedAt).toBeInstanceOf(Date);

  // A no stands for two weeks: the firings meanwhile ask nothing, and list nothing they didn't before scripts.
  await s.fire();
  expect(routineCalls()).toHaveLength(3);
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  await f.db.update(schema.routines).set({ scriptAskedAt: new Date(Date.now() - 15 * DAY) });
  await s.fire();
  expect(routineCalls()).toHaveLength(5);
  // New work asks again at its next firing.
  await updateRoutine(routineDeps(f), f.owner.id, f.org.id, s.routine.id, { prompt: "Veja o preço do plano Pro." });
  expect((await routineRow(f, s.routine.id)).scriptAskedAt).toBeNull();

  // Asked again, it writes the script: tried with its message held back, then in shadow.
  plan = { answer: [SCRIPT] };
  const wrote = await s.fire();
  expect(wrote).toMatchObject({ status: "silent", summary: "Nada novo." });
  expect(lastRead()).toContain("Trial: It would have posted:");
  expect(await s.script()).toMatchObject({ status: "shadow", sourceRunId: wrote.agentRunId });
  expect(await messagesIn(f, f.general.id)).toEqual([]);
});

test("a routine that fires less than five times a week is never offered a script", async () => {
  const s = await scripted({ trigger: { type: "schedule", phrase: "toda segunda às 9h" } });
  for (let i = 0; i < 2; i++) {
    const run = await s.fire();
    expect(run).toMatchObject({ status: "silent", summary: "Nada novo." });
  }
  // One turn each, the tools they always had: no question, no script tool.
  expect(routineCalls()).toHaveLength(2);
  expect(routineCalls().every((c) => !c.request.tools?.some((t) => t.name === PROPOSE_SCRIPT_TOOL))).toBe(true);
  expect((await routineRow(f, s.routine.id)).scriptAskedAt).toBeNull();
});

test("the question's turn failing still ends the firing well, with its record, and it is asked again a day later", async () => {
  const s = await scripted();
  plan = { answerFails: true };
  const run = await s.fire();
  expect(run).toMatchObject({ status: "silent", summary: "Nada novo." });
  expect(routineCalls()).toHaveLength(2);
  const [agentRun] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, run.agentRunId ?? ""));
  expect(agentRun).toMatchObject({ status: "done", error: null });
  expect(await s.script()).toBeUndefined();
  // No answer came, which is no "no": the trace says why, and the question holds a day, not two weeks.
  const steps = await f.db
    .select({ data: schema.agentRunSteps.data })
    .from(schema.agentRunSteps)
    .where(and(eq(schema.agentRunSteps.runId, run.agentRunId ?? ""), eq(schema.agentRunSteps.kind, "context")));
  expect(steps.filter((x) => "scriptUnanswered" in x.data).map((x) => x.data)).toEqual([
    { scriptUnanswered: "failed" },
  ]);
  const askedAt = (await routineRow(f, s.routine.id)).scriptAskedAt;
  expect(Math.abs((askedAt?.getTime() ?? 0) + SCRIPT_ASK_AGAIN - Date.now() - SCRIPT_ASK_RETRY)).toBeLessThan(60_000);
  // Meanwhile a firing asks nothing; a day on, the next one asks, and this time it answers.
  plan = {};
  await s.fire();
  expect(routineCalls()).toHaveLength(3);
  await f.db
    .update(schema.routines)
    .set({ scriptAskedAt: new Date((askedAt?.getTime() ?? 0) - SCRIPT_ASK_RETRY - 60_000) })
    .where(eq(schema.routines.id, s.routine.id));
  await s.fire();
  expect(routineCalls()).toHaveLength(5);
  expect(JSON.stringify(routineCalls()[4]?.request.messages)).toContain(ASKED);
});

test("a script proposed before the question's turn failed was its answer: nothing says unanswered, the while holds", async () => {
  const s = await scripted();
  plan = { answer: [SCRIPT], answerFails: true, answerFailsAfter: 1 };
  const run = await s.fire();
  expect(run).toMatchObject({ status: "silent", summary: "Nada novo." });
  expect(await s.script()).toMatchObject({ status: "shadow", sourceRunId: run.agentRunId });
  const steps = await f.db
    .select({ data: schema.agentRunSteps.data })
    .from(schema.agentRunSteps)
    .where(and(eq(schema.agentRunSteps.runId, run.agentRunId ?? ""), eq(schema.agentRunSteps.kind, "context")));
  expect(steps.some((x) => "scriptUnanswered" in x.data)).toBe(false);
  const askedAt = (await routineRow(f, s.routine.id)).scriptAskedAt;
  expect((askedAt?.getTime() ?? 0) + SCRIPT_ASK_AGAIN - Date.now()).toBeGreaterThan(SCRIPT_ASK_AGAIN - 60_000);
});

test("asked about a script, its run only reads or writes one: anything else is refused, and its answer ends", async () => {
  const s = await scripted();
  plan = { answerHandsOff: "Sem script. O plano Pro custa R$ 100,00." };
  const run = await s.fire();
  // A firing with nothing new stays silent, however its answer insists: nothing is posted after its work.
  expect(run).toMatchObject({ status: "silent", summary: "Nada novo." });
  expect(await messagesIn(f, f.general.id)).toEqual([]);
  expect(lastRead()).toContain(REFUSALS.scriptAnswer);
  // Its work's turn, then the four its answer gets.
  expect(routineCalls()).toHaveLength(5);
  const [agentRun] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, run.agentRunId ?? ""));
  expect(agentRun).toMatchObject({ status: "done", error: null });
  expect(await s.script()).toBeUndefined();
});

test("a script reads a JSON answer whole, past what a model reads of a page", async () => {
  const s = await scripted();
  s.page.type = "application/json";
  s.page.body = JSON.stringify({ plan: "Pro", notes: "Notas longas. ".repeat(3000), price: "100,00" });
  expect(s.page.body.length).toBeGreaterThan(40_000);
  plan = { propose: [JSON_SCRIPT] };
  await s.fire();
  expect(lastRead()).toContain("O plano Pro custa R$ 100,00.");
  expect(await s.script()).toMatchObject({ status: "shadow" });
});

test("in shadow a script that escalates every firing is retired", async () => {
  const s = await scripted();
  await s.write();
  s.page.body = "<p>Página em manutenção</p>";
  for (let i = 1; i < RETIRE_AFTER_FAILURES; i++) await s.fire();
  expect(await s.script()).toMatchObject({ status: "shadow", failuresInRow: RETIRE_AFTER_FAILURES - 1 });
  await s.fire();
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "failing" });
});

test("its readers read the script's code, and who may change the routine sends it back to its agent", async () => {
  const s = await scripted();
  await s.promoted();
  const detail = await getRoutineScript(f.db, f.owner.id, f.org.id, s.routine.id);
  expect(detail).toMatchObject({ status: "active", code: SCRIPT, tools: ["web_fetch"] });
  // A member of its channel reads it too, but may not send it back.
  const ana = await addMember(f.db, f.org.id, "member", "Ana");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: ana.id });
  expect((await getRoutineScript(f.db, ana.id, f.org.id, s.routine.id))?.code).toBe(SCRIPT);
  expect(undoRoutineScript(routineDeps(f), ana.id, f.org.id, s.routine.id)).rejects.toMatchObject({
    code: "routine.editor_only",
  });

  const back = await undoRoutineScript(routineDeps(f), f.owner.id, f.org.id, s.routine.id);
  expect(back.script).toMatchObject({ status: "retired", retired: { reason: "undone", byUserId: f.owner.id } });
  const audit = await f.db.select().from(schema.auditLog);
  expect(audit.filter((a) => a.action === "routine.script_undone").map((a) => a.targetId)).toEqual([s.routine.id]);
  // Its agent does the next firing, and may not write another for a month, nor is it invited to.
  const turns = routineCalls().length;
  await s.fire();
  expect(routineCalls().length).toBe(turns + 1);
  expect(lastRead()).not.toContain("# A script for this routine");
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  // A week later the page no longer shows it.
  await f.db.update(schema.routineScripts).set({ retiredAt: new Date(Date.now() - 8 * DAY) });
  expect((await getRoutineView(f.db, f.owner.id, f.org.id, s.routine.id)).script).toBeNull();
  // After the month the routine is open to a script again.
  await f.db.update(schema.routineScripts).set({ retiredAt: new Date(Date.now() - 31 * DAY) });
  await s.fire();
  expect(lastTools()).toContain(PROPOSE_SCRIPT_TOOL);
});

test("habits turned off: the habit stops at once, nothing runs in the agent's place, nor is it asked; on, it is", async () => {
  const s = await scripted();
  await s.promoted();
  expect(await getRoutineView(f.db, f.owner.id, f.org.id, s.routine.id)).toMatchObject({
    scriptsAllowed: true,
    scriptable: true,
    script: { status: "active" },
  });
  // Who only reads the routine may not turn them off.
  const ana = await addMember(f.db, f.org.id, "member", "Ana");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: ana.id });
  expect(
    updateRoutine(routineDeps(f), ana.id, f.org.id, s.routine.id, { scriptsAllowed: false }),
  ).rejects.toMatchObject({ code: "routine.editor_only" });

  const off = await updateRoutine(routineDeps(f), f.owner.id, f.org.id, s.routine.id, { scriptsAllowed: false });
  // The switch says it: the habit it retired is not shown.
  expect(off).toMatchObject({ scriptsAllowed: false, scriptable: true, script: null });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "off", retiredByUserId: f.owner.id });
  // No edit of its work: the audit has the switch and nothing else.
  const updated = (await f.db.select().from(schema.auditLog)).filter((a) => a.action === "routine.updated");
  expect(updated.at(-1)?.details).toEqual({ before: { scriptsAllowed: true }, after: { scriptsAllowed: false } });

  // Its agent does every firing with the tools it always had, and is never asked, even with its question long past.
  await f.db.update(schema.routines).set({ scriptAskedAt: null });
  for (let i = 0; i < 2; i++) {
    const turns = routineCalls().length;
    const run = await s.fire();
    expect(run).toMatchObject({ status: "silent", summary: "Nada novo.", script: null });
    expect(routineCalls().length).toBe(turns + 1);
    expect(lastRead()).not.toContain(ASKED);
    expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  }
  expect((await routineRow(f, s.routine.id)).scriptAskedAt).toBeNull();
  // A trial that passed as they were turned off is saved no more.
  const proposal = {
    orgId: f.org.id,
    routineId: s.routine.id,
    agentId: f.agent.id,
    code: SCRIPT,
    summary: "Avisa quando o preço do plano Pro muda.",
    tools: ["web_fetch"],
    state: {},
    sourceRunId: crypto.randomUUID(),
  };
  expect(await saveScript(f.db, proposal)).toBeNull();

  // On again: the next firing asks for one, and the habit it writes is tested beside the agent as ever.
  const on = await updateRoutine(routineDeps(f), f.owner.id, f.org.id, s.routine.id, { scriptsAllowed: true });
  expect(on).toMatchObject({ scriptsAllowed: true, script: null });
  plan = { answer: [SCRIPT] };
  await s.fire();
  expect(lastRead()).toContain("Your last script for it was retired: a person turned scripts off for it");
  expect(await s.script()).toMatchObject({ status: "shadow", retiredReason: null });
  expect((await getRoutineView(f.db, f.owner.id, f.org.id, s.routine.id)).script).toMatchObject({ status: "shadow" });
});

test("habits are off by default: its agent does every firing, unasked, until a person turns them on", async () => {
  const s = await scripted({}, false);
  expect(await getRoutineView(f.db, f.owner.id, f.org.id, s.routine.id)).toMatchObject({
    scriptsAllowed: false,
    scriptable: true,
    script: null,
  });
  for (let i = 0; i < 2; i++) {
    const run = await s.fire();
    expect(run).toMatchObject({ status: "silent", summary: "Nada novo.", script: null });
    expect(lastRead()).not.toContain(ASKED);
    expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  }
  expect((await routineRow(f, s.routine.id)).scriptAskedAt).toBeNull();
  expect(await s.script()).toBeUndefined();

  // Turned on, the next firing asks, and the habit it writes is tested beside the agent.
  const on = await updateRoutine(routineDeps(f), f.owner.id, f.org.id, s.routine.id, { scriptsAllowed: true });
  expect(on).toMatchObject({ scriptsAllowed: true, script: null });
  plan = { answer: [SCRIPT] };
  await s.fire();
  expect(await s.script()).toMatchObject({ status: "shadow" });
  expect((await routineRow(f, s.routine.id)).scriptAskedAt).toBeInstanceOf(Date);
});

/** What only habits send the database: their table, their marks on a run's steps, their settling's and turn's reads. */
const HABIT_STATEMENTS = [
  /"routine_scripts"/,
  /\? 'routineScript'/,
  /\? 'scriptOffer'/,
  /\? 'scriptAsked'/,
  /select "script", "agent_run_id" from "routine_runs"/,
  /from "routines" inner join "routine_runs"/,
];
const habitStatements = (issued: string[]) => issued.filter((q) => HABIT_STATEMENTS.some((p) => p.test(q)));

test("habits off: a firing and its tool calls send the database nothing of habits; on, the same firing does", async () => {
  const s = await scripted({}, false);
  // The agent reports through `hand_off`: a tool call through the gateway, besides the listing every run makes.
  plan = { news: "O plano Pro custa R$ 100,00." };
  const off = await issuedBy(() => s.fire());
  expect(habitStatements(off)).toEqual([]);
  expect(await messagesIn(f, f.general.id)).toHaveLength(1);

  // On, the same firing reads what habits need: what proves the list above names them.
  await f.db.update(schema.routines).set({ scriptsAllowed: true }).where(eq(schema.routines.id, s.routine.id));
  const on = await issuedBy(() => s.fire());
  for (const pattern of HABIT_STATEMENTS.slice(0, 4)) expect(on.some((q) => pattern.test(q))).toBe(true);
  expect(on.some((q) => HABIT_STATEMENTS[5]?.test(q))).toBe(true);
});

test("its tool lists itself from its firing's offer: nothing read where habits are off, one read where on", async () => {
  const s = await scripted({}, false);
  const source = createRoutineScriptToolSource({ tools: () => f.tools, judge: f.context.judge });
  const listed = async (runId: string, by: RunAuthority | null | "none") => {
    const ctx: ToolContext = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId,
      channelId: f.general.id,
      threadRootId: "",
      triggerMessageId: "",
      background: by !== null && by !== "none" && by.kind === "routine",
    };
    const run = by === "none" ? undefined : { authority: Promise.resolve(by) };
    const { result, queries } = await countQueries(() => source.tools(ctx, run));
    return { tools: result.map((t) => t.name), queries };
  };
  const authorityOf = async (runId: string) => runAuthorityById(f.db, f.org.id, runId);

  const off = await s.fire();
  const offRun = off.agentRunId ?? "";
  expect(await listed(offRun, await authorityOf(offRun))).toEqual({ tools: [], queries: 0 });
  // A person's run, and an approved action's call (no authority read): nothing either.
  expect(await listed(offRun, { kind: "person", personId: f.owner.id })).toEqual({ tools: [], queries: 0 });
  expect(await listed(offRun, "none")).toEqual({ tools: [], queries: 0 });

  // On: the firing asked (its offer on its steps) lists it with one read; the next, not asked, reads the same once.
  await f.db.update(schema.routines).set({ scriptsAllowed: true }).where(eq(schema.routines.id, s.routine.id));
  const asked = await s.fire();
  const askedRun = asked.agentRunId ?? "";
  expect(await listed(askedRun, await authorityOf(askedRun))).toEqual({ tools: [PROPOSE_SCRIPT_TOOL], queries: 1 });
  const next = await s.fire();
  const nextRun = next.agentRunId ?? "";
  expect(await listed(nextRun, await authorityOf(nextRun))).toEqual({ tools: [], queries: 1 });
});

test("a computer brain's calls see the same offer: its firing lists the habit's tool, an ordinary firing doesn't", async () => {
  const s = await scripted({}, false);
  const bridged = async (runId: string) =>
    (await toolsForRun(f.jobDeps, { orgId: f.org.id, agentId: f.agent.id, runId, machineId: "m-1" })).map(
      (t) => t.name,
    );
  const off = await s.fire();
  expect(await bridged(off.agentRunId ?? "")).not.toContain(PROPOSE_SCRIPT_TOOL);
  expect(await bridged(off.agentRunId ?? "")).toContain("hand_off");
  await f.db.update(schema.routines).set({ scriptsAllowed: true }).where(eq(schema.routines.id, s.routine.id));
  const asked = await s.fire();
  expect(await bridged(asked.agentRunId ?? "")).toContain(PROPOSE_SCRIPT_TOOL);
  const next = await s.fire();
  expect(await bridged(next.agentRunId ?? "")).not.toContain(PROPOSE_SCRIPT_TOOL);
});

test("a habit fits a routine that fires five times a week or more, of a kind that takes one, paused or not", async () => {
  const s = await scripted({ trigger: { type: "schedule", phrase: "toda segunda às 9h" } });
  const view = () => getRoutineView(f.db, f.owner.id, f.org.id, s.routine.id);
  expect(await view()).toMatchObject({ scriptsAllowed: true, scriptable: false, script: null });
  const daily = { type: "schedule", phrase: "todo dia às 9h" } as const;
  await updateRoutine(routineDeps(f), f.owner.id, f.org.id, s.routine.id, { trigger: daily });
  expect((await view()).scriptable).toBe(true);
  // Paused, it still fits: its switch stays where it was.
  await updateRoutine(routineDeps(f), f.owner.id, f.org.id, s.routine.id, { active: false });
  expect((await view()).scriptable).toBe(true);
  // A reminder never does.
  await f.db
    .update(schema.routines)
    .set({ target: { type: "channel", channelId: f.general.id, reminder: true } })
    .where(eq(schema.routines.id, s.routine.id));
  expect((await view()).scriptable).toBe(false);
});

test("an active script hands its agent the firing it can't decide and the ones it fails, with why", async () => {
  const s = await scripted();
  await s.promoted();
  s.page.body = "<p>Página em manutenção</p>";
  const handed = await s.fire();
  expect(handed).toMatchObject({ status: "silent", summary: "Nada novo." });
  expect(handed.script).toMatchObject({ mode: "active", outcome: "escalate", calls: 1 });
  expect(lastRead()).toContain("# Your script handed you this firing");
  // In the words people read it is the routine's habit, the name the page gives it.
  expect(lastRead()).toContain(
    'call it the habit, never the script, in the language you write in ("o hábito" in Portuguese',
  );
  expect(lastRead()).toContain("O preço sumiu da página.");
  expect(lastRead()).toContain("Página em manutenção");
  // That firing may write a better script.
  expect(lastTools()).toContain(PROPOSE_SCRIPT_TOOL);
  expect(await s.script()).toMatchObject({ status: "active", escalated: 1 });

  s.page.fail = true;
  for (let i = 1; i <= RETIRE_AFTER_FAILURES; i++) {
    const failed = await s.fire();
    expect(failed.status).toBe("silent");
    expect(failed.script).toMatchObject({ mode: "active", outcome: "error", code: "script.tool" });
    expect(lastRead()).toContain("# Your script failed this firing");
    expect(lastRead()).toContain("People know this script as the routine's habit");
  }
  expect(lastRead()).toContain("so it was retired and the routine is yours again");
  expect(await s.script()).toMatchObject({
    status: "retired",
    retiredReason: "failing",
    failuresInRow: RETIRE_AFTER_FAILURES,
  });
});

test("in shadow an escalation proves nothing, a disagreement retires the script, and the invitation waits", async () => {
  const s = await scripted();
  await s.write();
  s.page.body = "<p>Página em manutenção</p>";
  const neutral = await s.fire();
  expect(neutral.script).toMatchObject({ mode: "shadow", outcome: "escalate" });
  expect(neutral.script?.verdict).toBeUndefined();
  expect(lastRead()).not.toContain("# Your script");
  expect(await s.script()).toMatchObject({ status: "shadow", agreements: 0 });

  // The agent reports where its script would have stayed silent.
  s.page.body = priced("100,00");
  plan = { news: "Lembrete: o plano Pro segue em R$ 100,00." };
  const disagreed = await s.fire();
  expect(disagreed).toMatchObject({ status: "reported" });
  expect(disagreed.script).toMatchObject({ mode: "shadow", outcome: "silent", verdict: "disagreed" });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "disagreed" });

  plan = {};
  await s.fire();
  expect(lastRead()).not.toContain("# A script for this routine");
  await f.db.update(schema.routineScripts).set({ retiredAt: new Date(Date.now() - 8 * DAY) });
  await s.fire();
  expect(lastRead()).toContain("# A script for this routine");
  expect(lastRead()).toContain("it disagreed with you on a firing");
  expect(lastTools()).toContain(PROPOSE_SCRIPT_TOOL);
});

test("where both report, the script's message must say what its agent posted: code, then the judge", async () => {
  const s = await scripted();
  await s.write();
  // The same message: code agrees, nobody is asked, and the held-back message leaves the routine run.
  s.page.body = priced("120,00");
  plan = { news: "O plano Pro agora custa R$ 120,00 (antes R$ 100,00)." };
  const same = await s.fire();
  expect(same.status).toBe("reported");
  expect(same.script).toMatchObject({ mode: "shadow", outcome: "report", verdict: "agreed" });
  expect(same.script).not.toHaveProperty("message");
  expect(reportJudgments()).toHaveLength(0);
  expect(await s.script()).toMatchObject({ status: "shadow", agreements: 1 });

  // Other words: the judge's to weigh. Unsure, the firing proves nothing either way.
  s.page.body = priced("130,00");
  plan = { news: "Novo preço do Pro: R$ 130,00 por mês (era R$ 120,00)." };
  judged = 0.6;
  const unsure = await s.fire();
  expect(unsure.script).toMatchObject({ mode: "shadow", outcome: "report" });
  expect(unsure.script).not.toHaveProperty("verdict");
  expect(unsure.script).not.toHaveProperty("message");
  expect(reportJudgments().map((c) => c.state)).toEqual([
    {
      agent: "Novo preço do Pro: R$ 130,00 por mês (era R$ 120,00).",
      script: "O plano Pro agora custa R$ 130,00 (antes R$ 120,00).",
      first_run: false,
    },
  ]);
  expect(await s.script()).toMatchObject({ status: "shadow", agreements: 1 });

  // Sure they say the same: they agree.
  s.page.body = priced("140,00");
  plan = { news: "Novo preço do Pro: R$ 140,00 por mês (era R$ 130,00)." };
  judged = 0.9;
  expect((await s.fire()).script).toMatchObject({ verdict: "agreed" });
  expect(await s.script()).toMatchObject({ status: "shadow", agreements: 2 });

  // The same sentence with another number: they disagree, and the script is retired.
  s.page.body = priced("150,00");
  plan = { news: "O plano Pro agora custa R$ 155,00 (antes R$ 140,00)." };
  judged = 0.1;
  expect((await s.fire()).script).toMatchObject({ verdict: "disagreed" });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "disagreed" });
});

test("an agent whose words were delivered for it proves nothing; one that woke itself disagrees", async () => {
  const s = await scripted({ report: "always" });
  await s.write();
  // It handed nothing off: its last words went to the conversation for it, to tell the people. Nothing to compare.
  s.page.body = priced("120,00");
  const delivered = await s.fire();
  expect(delivered).toMatchObject({ status: "reported", code: "auto_report" });
  expect(delivered.script).toMatchObject({ mode: "shadow", outcome: "report" });
  expect(delivered.script).not.toHaveProperty("verdict");
  expect(await s.script()).toMatchObject({ status: "shadow", agreements: 0 });

  // It woke itself to act where its script would only have posted.
  s.page.body = priced("130,00");
  plan = { news: "O preço do Pro mudou: revise as propostas abertas com o time.", wake: true };
  judged = 1;
  const woke = await s.fire();
  expect(woke.status).toBe("reported");
  expect(woke.script).toMatchObject({ mode: "shadow", outcome: "report", verdict: "disagreed" });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "disagreed" });
  expect(reportJudgments()).toHaveLength(0);
});

test("a trial's report must say what its agent posted on that firing, its empty memory aside", async () => {
  const s = await scripted();
  judged = 0.1;
  plan = { reportFirst: true, news: "Preço do Pro hoje: R$ 100,00.", propose: [SCRIPT, TODAY_SCRIPT] };
  const run = await s.fire();
  expect(run.status).toBe("reported");
  const told = lastRead();
  expect(told).toContain("The trial's message doesn't say what you posted on this firing.");
  expect(told).toContain("O plano Pro agora custa R$ 100,00.");
  expect(told).toContain("(2 left in this run)");
  expect(reportJudgments().map((c) => c.state)).toEqual([
    { agent: "Preço do Pro hoje: R$ 100,00.", script: "O plano Pro agora custa R$ 100,00.", first_run: true },
  ]);
  // Its second try says what it posted: code agrees, and it is saved.
  expect(told).toContain("Trial: It would have posted:");
  expect(await s.script()).toMatchObject({ status: "shadow", code: TODAY_SCRIPT, sourceRunId: run.agentRunId });
  expect(reportJudgments()).toHaveLength(1);
  expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual(["Preço do Pro hoje: R$ 100,00."]);
});

test("an active script is rechecked beside its agent, and an edit to its routine retires it", async () => {
  const s = await scripted();
  await s.promoted();
  // A daily routine's script goes back beside its agent for one firing every 14 days.
  await f.db.update(schema.routineScripts).set({ reviewedAt: new Date(Date.now() - 15 * DAY) });
  const turns = routineCalls().length;
  const recheck = await s.fire();
  expect(recheck.script).toMatchObject({ mode: "recheck", outcome: "silent", verdict: "agreed" });
  expect(routineCalls().length).toBe(turns + 1);
  expect(lastTools()).not.toContain(PROPOSE_SCRIPT_TOOL);
  const reviewed = await s.script();
  expect(reviewed?.status).toBe("active");
  expect(Date.now() - (reviewed?.reviewedAt.getTime() ?? 0)).toBeLessThan(60_000);

  await updateRoutine(routineDeps(f), f.owner.id, f.org.id, s.routine.id, { prompt: "Veja o preço do plano Max." });
  expect(await s.script()).toMatchObject({ status: "retired", retiredReason: "edited", retiredByUserId: f.owner.id });
});

test("on a routine that reports every time, an active script's silence goes to its agent", async () => {
  const s = await scripted({ report: "always" });
  await s.promoted();
  const run = await s.fire();
  expect(run.script).toMatchObject({ mode: "active", outcome: "escalate" });
  expect(lastRead()).toContain("The routine reports every time");
  expect(run.status).toBe("reported");
});

test("an active script's report that reaches nobody keeps its news for the next firing, and isn't a firing it did", async () => {
  const s = await scripted();
  await s.promoted();
  const before = (await messagesIn(f, f.general.id)).length;
  s.page.body = priced("120,00");
  // Its creator leaves the channel while it reads: the firing had started, its report has nowhere to go.
  let left: (typeof schema.channelMembers.$inferSelect)[] = [];
  s.page.during = async () => {
    left = await f.db
      .delete(schema.channelMembers)
      .where(and(eq(schema.channelMembers.channelId, f.general.id), eq(schema.channelMembers.userId, f.owner.id)))
      .returning();
  };
  const turns = routineCalls().length;
  const blocked = await s.fire();
  expect(left).toHaveLength(1);
  expect(blocked).toMatchObject({ status: "skipped", code: "creator_no_access" });
  expect(blocked.script).toMatchObject({ mode: "active", outcome: "report" });
  expect(routineCalls().length).toBe(turns);
  expect(await messagesIn(f, f.general.id)).toHaveLength(before);
  expect(await s.script()).toMatchObject({
    status: "active",
    finished: 0,
    failuresInRow: 0,
    state: { price: "100,00" },
  });

  // Back in the channel, the next firing finds the same news and says it.
  s.page.during = undefined;
  await f.db.insert(schema.channelMembers).values(left);
  const told = await s.fire();
  expect(told.status).toBe("reported");
  expect(told.script).toMatchObject({ mode: "active", outcome: "report" });
  const [post] = await messagesIn(f, f.general.id);
  expect(post?.body).toContain("O plano Pro agora custa R$ 120,00 (antes R$ 100,00).");
  expect(await s.script()).toMatchObject({ status: "active", finished: 1, state: { price: "120,00" } });
});

test("at a recheck a script that hands every firing back proves nothing: the third in a row retires it", async () => {
  const s = await scripted();
  await s.promoted();
  s.page.body = "<p>Página em manutenção</p>";
  for (let i = 1; i <= RETIRE_AFTER_FAILURES; i++) {
    await f.db.update(schema.routineScripts).set({ reviewedAt: new Date(Date.now() - 15 * DAY) });
    const recheck = await s.fire();
    expect(recheck.script).toMatchObject({ mode: "recheck", outcome: "escalate" });
    expect(recheck.script?.verdict).toBeUndefined();
    // The agent did the firing: nothing of the script reached it.
    expect(lastRead()).not.toContain("# Your script");
  }
  expect(await s.script()).toMatchObject({
    status: "retired",
    retiredReason: "failing",
    failuresInRow: RETIRE_AFTER_FAILURES,
  });
});

test("a proposal that doesn't load, reads what it may not or doesn't end is refused with why, three tries a run", async () => {
  const s = await scripted();
  plan = {
    propose: [
      "export default async function ( {",
      `export default async function ({ tools, report }) { await tools.send_email({ to: "a@example.com" }); return report("ok"); }`,
      `export default async function ({ tools }) { await tools.web_fetch({ url: "${url}" }); return 42; }`,
      SCRIPT,
    ],
  };
  const run = await s.fire();
  expect(run.status).toBe("silent");
  const told = lastRead();
  expect(told).toContain("The script doesn't load");
  // With the shape it must have, which the error alone doesn't say.
  expect(told).toContain(
    "Its module's default export does the work, and nothing is awaited outside it: `export default async function ({ tools, state, report, silent, escalate }) { … }`.",
  );
  expect(told).toContain("(2 left in this run)");
  expect(told).toContain("These aren't reads you may use here: send_email.");
  expect(told).toContain("(1 left in this run)");
  expect(told).toContain("The trial failed (script.ending)");
  expect(told).toContain("Calls: web_fetch.");
  expect(told).toContain("That was the last of this run's 3 tries");
  expect(await s.script()).toBeUndefined();
});

test("the reads a script's code names, and its tool's place in the routine policy", () => {
  expect(
    namedTools(`
      const a = await tools.list_issues({});
      const b = await tools?.get_issue({ id: a });
      const c = await tools["web_fetch"]({ url: "https://example.com" });
      const { search, "read-page": page } = tools;
      const go = ({ tools: { look } }) => look;
      const notATool = toolsByName.send_email;
    `),
  ).toEqual(["get_issue", "list_issues", "look", "read-page", "search", "web_fetch"]);
  expect(toolKind({ name: PROPOSE_SCRIPT_TOOL, scope: "" })).toEqual({ kind: "self" });
  expect(toolKind({ name: PROPOSE_SCRIPT_TOOL, scope: "mail:send" }).kind).not.toBe("self");
  // Once asked about its script, a run looks, writes the script or ends: nothing that acts.
  const answers = (name: string, scope = "") => scriptAnswerAllows({ name, scope });
  expect(["web_fetch", "pass", PROPOSE_SCRIPT_TOOL].every((n) => answers(n))).toBe(true);
  expect(["hand_off", "update_widget", "post_message", "set_status"].some((n) => answers(n))).toBe(false);
  expect(answers("create_artifact", "drive:write")).toBe(false);
  expect(answers("list_issues", "github:read")).toBe(true);
  expect(answers("create_issue", "github:write")).toBe(false);
});

test("an active script is rechecked sooner the more often its routine fires", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const ago = (days: number) => ({ status: "active", reviewedAt: new Date(now.getTime() - days * DAY) });
  expect(firingMode({ status: "shadow", reviewedAt: new Date(0) }, 7, now)).toBe("shadow");
  expect(firingMode(ago(13), 7, now)).toBe("active");
  expect(firingMode(ago(14), 7, now)).toBe("recheck");
  const unnecessary = () => {
    throw new Error("This review does not depend on the schedule");
  };
  expect(firingMode(ago(1), unnecessary, now)).toBe("active");
  expect(firingMode(ago(28), unnecessary, now)).toBe("recheck");
  expect(firingMode(ago(7), () => 168, now)).toBe("recheck");
  expect(firingMode(ago(7), () => 7, now)).toBe("active");
  expect(firingMode(ago(6), 24 * 7, now)).toBe("active");
  expect(firingMode(ago(7), 24 * 7, now)).toBe("recheck");
  expect(firingMode(ago(27), 1, now)).toBe("active");
  expect(firingMode(ago(28), 1, now)).toBe("recheck");
});

test("an occurrence on the week boundary belongs to exactly one week", () => {
  const at = new Date("2026-12-18T08:00:00.000Z");
  const counts = ["0 8 * * 1-5", "0 8 * * *", "0 * * * *"].map((cron) =>
    firingsPerWeek({ rule: null, timezone: "UTC", cron }, at),
  );
  expect(counts).toEqual([5, 7, 168]);
});
