import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import {
  addChannelMember,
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
  undoRoutineScript,
  updateRoutine,
} from "../src";
import { toolKind } from "../src/tools/run-policy";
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
 * ADR 0311: a routine's agent writes the routine's work as a script, tried at once with its message held back; it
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

/** What the agent does in the next firing. */
interface Plan {
  /** The scripts it proposes, one per call, in order. */
  propose?: string[];
  /** Its own report; none: it finds nothing new. */
  news?: string;
}

let f: Fixture;
let plan: Plan = {};
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
  plan = {};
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

async function scripted(input: Partial<RoutineInput> = {}) {
  const page = { body: priced("100,00"), fail: false };
  f = await setup({
    handOff: true,
    routineScripts: true,
    toolSources: [
      createWebToolSource({
        resolveHost: async () => ["93.184.216.34"],
        fetch: async (address) => {
          if (String(address) !== url) throw new Error("unexpected URL");
          if (page.fail) throw new Error("connection reset");
          return new Response(page.body, { headers: { "Content-Type": "text/html" } });
        },
      }),
    ],
    reply(req) {
      if (!isRoutine(req)) return { chunks: ["OK"] };
      if (JSON.stringify(req.messages).includes("Posted.")) return { chunks: ["Feito."] };
      const code = plan.propose?.[proposalsIn(req)];
      if (code !== undefined)
        return {
          chunks: [],
          toolUses: [
            { name: PROPOSE_SCRIPT_TOOL, input: { code, summary: "Avisa quando o preço do plano Pro muda." } },
          ],
        };
      if (plan.news) return { chunks: [], toolUses: [{ name: "hand_off", input: { message: plan.news } }] };
      return { chunks: ["Nada novo."] };
    },
  });
  const routine = await channelRoutine(f, {
    name: "Preço do Pro",
    prompt: "Veja o preço do plano Pro e avise quando mudar.",
    ...input,
  });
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
  expect(told).toContain("O plano Pro agora custa R$ 100,00.");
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

test("an active script hands its agent the firing it can't decide and the ones it fails, with why", async () => {
  const s = await scripted();
  await s.promoted();
  s.page.body = "<p>Página em manutenção</p>";
  const handed = await s.fire();
  expect(handed).toMatchObject({ status: "silent", summary: "Nada novo." });
  expect(handed.script).toMatchObject({ mode: "active", outcome: "escalate", calls: 1 });
  expect(lastRead()).toContain("# Your script handed you this firing");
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
});

test("an active script is rechecked sooner the more often its routine fires", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const ago = (days: number) => ({ status: "active", reviewedAt: new Date(now.getTime() - days * DAY) });
  expect(firingMode({ status: "shadow", reviewedAt: new Date(0) }, 7, now)).toBe("shadow");
  expect(firingMode(ago(13), 7, now)).toBe("active");
  expect(firingMode(ago(14), 7, now)).toBe("recheck");
  expect(firingMode(ago(6), 24 * 7, now)).toBe("active");
  expect(firingMode(ago(7), 24 * 7, now)).toBe("recheck");
  expect(firingMode(ago(27), 1, now)).toBe("active");
  expect(firingMode(ago(28), 1, now)).toBe("recheck");
});
