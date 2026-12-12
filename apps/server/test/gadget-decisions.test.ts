import { afterEach, expect, test } from "bun:test";
import { type Database, eq, schema } from "@agenteschat/db";
import {
  type ApprovalView,
  confirmGadgetPairing,
  type GadgetRow,
  pollGadgetPairing,
  startGadgetPairing,
} from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import {
  createGadgetDecisions,
  type DecisionSession,
  type GadgetDecision,
  MAX_BODY,
} from "../src/realtime/gadget-decisions";
import { createGadgetSockets, type GadgetSocketData } from "../src/realtime/gadgets";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

const log = { info() {}, warn() {} };

/** A database that answers the two small reads a card makes: the channels' names and the workspace's accent. */
const fakeDb = (channels: { id: string; name: string }[] = [], accent: string | null = null) =>
  ({
    select: () => ({
      from: (table: unknown) => ({
        where: async () => (table === schema.channels ? channels : [{ accent }]),
      }),
    }),
  }) as unknown as Database;

function setup(opts: { decisions2: boolean; db?: Database }) {
  const sent: Record<string, unknown>[] = [];
  const approved: { id: string; input: Record<string, unknown> }[] = [];
  const decisions = createGadgetDecisions<object, DecisionSession>({
    db: opts.db ?? fakeDb(),
    pubsub: {} as never,
    log,
    send: (_ws, frame) => void sent.push(frame),
    decideApproval: (async (
      _deps: unknown,
      _user: string,
      _org: string,
      id: string,
      input: Record<string, unknown>,
    ) => {
      approved.push({ id, input });
      return {};
    }) as never,
  });
  const session = (): DecisionSession => ({
    gadget: { id: "g1", userId: "u1", orgId: "o1" } as GadgetRow,
    decisions: new Map(),
    decides: true,
    decisions2: opts.decisions2,
    steps: false,
  });
  return { ...decisions, sent, approved, session, ws: {} };
}

const approval = (over: Partial<ApprovalView>): ApprovalView =>
  ({
    id: "a1",
    agentId: "ag1",
    tool: "run_code",
    scope: "sandbox",
    title: "Run code",
    detail: "",
    params: {},
    email: null,
    connector: null,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    ...over,
  }) as ApprovalView;

test("a command shows its literal body and where it runs, with no risk mark when its kind is known", () => {
  const { decisionOfApproval } = setup({ decisions2: true });
  const d = decisionOfApproval(
    approval({ params: { language: "bash", code: "npm test", why: "Check the build", computer: "Mesa" } }),
  );
  expect(d).toMatchObject({
    kind: "approval",
    body: "npm test",
    where: "no computador Mesa",
    detail: "Check the build",
    yes: "Aprovar",
    no: "Recusar",
  });
  expect(d.risk).toBeUndefined();
  expect(d.mode).toBeUndefined();
  expect(d.expiresAt).toBeDefined();
});

test("a task on the agent's own computer says so, and a shell task shows its command", () => {
  const { decisionOfApproval } = setup({ decisions2: true });
  const d = decisionOfApproval(
    approval({ tool: "start_task", params: { title: "Build", executor: "shell", command: "make", branch: "x" } }),
  );
  expect(d).toMatchObject({ body: "make", where: "no computador do agente · ramo x" });
});

test("a command with no kind (pipe, sudo, rm -rf, a script, any code but bash) is high risk, its body still shown", () => {
  const { decisionOfApproval } = setup({ decisions2: true });
  for (const params of [
    { language: "bash", code: "cat a | tee b" },
    { language: "bash", code: "sudo systemctl stop x" },
    { language: "bash", code: "rm -rf build" },
    { language: "python", code: "print(1)" },
  ]) {
    const d = decisionOfApproval(approval({ params }));
    expect(d.risk).toBe("high");
    expect(d.body).toBe(params.code);
  }
});

test("merge, deploy, delete and payment are high risk; a plain read is not", () => {
  const { decisionOfApproval } = setup({ decisions2: true });
  for (const tool of ["merge_pull_request", "deploy_site", "delete_file", "create_refund"])
    expect(decisionOfApproval(approval({ tool, scope: "", params: {} })).risk).toBe("high");
  expect(decisionOfApproval(approval({ tool: "get_issue", scope: "", params: {} })).risk).toBeUndefined();
});

test("an email shows who it goes to and its subject and body; a send is high risk, a draft is not", () => {
  const { decisionOfApproval } = setup({ decisions2: true });
  const email = { to: ["ana@example.com", "bia@example.com"], subject: "Proposta", body: "Segue em anexo." };
  const send = decisionOfApproval(approval({ tool: "send_email", scope: "mail:send", email } as never));
  expect(send).toMatchObject({
    where: "e-mail para ana@example.com, bia@example.com",
    body: "Proposta\n\nSegue em anexo.",
  });
  expect(send.risk).toBe("high");
  const draft = decisionOfApproval(approval({ tool: "draft_reply", scope: "mail:draft", email } as never));
  expect(draft.body).toBe("Proposta\n\nSegue em anexo.");
  expect(draft.risk).toBeUndefined();
});

test("a command too long for the screen is only told to open the app, and a yes from the Charm is refused", async () => {
  const { decisionOfApproval, showDecision, decide, session, sent, approved, ws } = setup({ decisions2: true });
  const s = session();
  const long = `echo ${"a".repeat(MAX_BODY)}`;
  const d = decisionOfApproval(approval({ params: { language: "bash", code: long } }));
  expect(d.mode).toBe("open_app");
  expect(d.body).toBeUndefined();
  expect(d.why_app).toBeTruthy();
  showDecision(ws, s, d);
  await decide(ws, s, "a1", { yes: true });
  expect(approved).toEqual([]);
  expect(sent.at(-1)).toMatchObject({ type: "decided", id: "a1", ok: false });
  expect(s.decisions.has("a1")).toBe(true);
});

test("approving from the Charm never asks to keep it for good, and refusing says it was the Charm", async () => {
  const { decisionOfApproval, showDecision, decide, session, sent, approved, ws } = setup({ decisions2: true });
  const s = session();
  showDecision(ws, s, decisionOfApproval(approval({ id: "a1", params: { language: "bash", code: "ls" } })));
  showDecision(ws, s, decisionOfApproval(approval({ id: "a2", params: { language: "bash", code: "ls" } })));
  await decide(ws, s, "a1", { yes: true });
  await decide(ws, s, "a2", { yes: false });
  expect(approved).toEqual([
    { id: "a1", input: { decision: "approve" } },
    { id: "a2", input: { decision: "refuse", reason: "Recusado pelo Charm" } },
  ]);
  for (const { input } of approved) expect(input).not.toHaveProperty("always");
  expect(sent.filter((f) => f.type === "decided")).toEqual([
    { type: "decided", id: "a1", ok: true, text: "Aprovado" },
    { type: "decided", id: "a2", ok: true, text: "Recusado" },
  ]);
});

test("an older firmware gets exactly the frame it always did, whatever the decision carries", () => {
  const { decisionOfApproval, showDecision, session, sent, ws } = setup({ decisions2: false });
  showDecision(
    ws,
    session(),
    decisionOfApproval(approval({ params: { language: "bash", code: "rm -rf x", why: "Clean" } })),
  );
  expect(sent).toEqual([
    {
      type: "decision",
      id: "a1",
      kind: "approval",
      agentId: "ag1",
      title: expect.any(String),
      detail: "Clean",
      yes: "Aprovar",
      no: "Recusar",
    },
  ]);
});

test("a firmware that announced decisions2 gets the new fields in the same frame", () => {
  const { decisionOfApproval, showDecision, session, sent, ws } = setup({ decisions2: true });
  showDecision(ws, session(), decisionOfApproval(approval({ params: { language: "bash", code: "rm -rf x" } })));
  expect(sent[0]).toMatchObject({
    type: "decision",
    id: "a1",
    risk: "high",
    body: "rm -rf x",
    where: expect.any(String),
  });
});

test("an expired request is not shown", () => {
  const { decisionOfApproval, showDecision, session, sent, ws } = setup({ decisions2: true });
  showDecision(ws, session(), decisionOfApproval(approval({ expiresAt: new Date(Date.now() - 1000).toISOString() })));
  expect(sent).toEqual([]);
});

const agentCard = (draft: Record<string, unknown>) => ({
  actionCard: {
    kind: "agent_proposal",
    state: "pending",
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    params: {
      why: "Preciso de ajuda com pesquisa",
      draft: {
        name: "Vita",
        handle: "vita",
        role: "Pesquisadora",
        appearance: { color: "rose", eyes: "happy", accessory: "bow" },
        channelIds: ["c1"],
        access: [{}, {}],
        mail: [{}],
        routine: { name: "r" },
        ai: { kind: "account", label: "OpenCode Go" },
        ...draft,
      },
    },
  },
});

test("a proposed agent shows its look, who it is, what it thinks with, its channel and what Criar gives", async () => {
  const { decisionOfCard, showDecision, session, sent, ws } = setup({
    decisions2: true,
    db: fakeDb([{ id: "c1", name: "pesquisa" }]),
  });
  const d = await decisionOfCard("o1", "ag1", "m1", agentCard({}));
  expect(d).toMatchObject({
    kind: "agent",
    title: "Criar o agente Vita?",
    yes: "Criar",
    lines: ["@vita · Pesquisadora", "Pensa com OpenCode Go", "No canal #pesquisa", "+2 apps · e-mail · rotina"],
    look: { color: "rose", eyes: "happy", accessory: "bow", gradient: [expect.any(String), expect.any(String)] },
  });
  showDecision(ws, session(), d as GadgetDecision);
  expect(sent[0]).toMatchObject({ look: { color: "rose" } });
});

test("a proposal with no look draws the default, with the workspace's accent on sky", async () => {
  const { decisionOfCard } = setup({ decisions2: true, db: fakeDb([], "#ff0000") });
  const plain = setup({ decisions2: true });
  const d = await decisionOfCard(
    "o1",
    "ag1",
    "m1",
    agentCard({ appearance: null, channelIds: [], access: [], mail: [], routine: null, ai: { kind: "none" } }),
  );
  const base = await plain.decisionOfCard("o1", "ag1", "m1", agentCard({ appearance: null }));
  expect(d?.look).toMatchObject({ color: "sky", eyes: "round", accessory: "none" });
  expect(d?.lines).toEqual(["@vita · Pesquisadora"]);
  expect(d?.look?.gradient).not.toEqual(base?.look?.gradient);
});

test("a proposed team counts its agents, names them with their roles and draws the leader", async () => {
  const { decisionOfCard } = setup({ decisions2: true });
  const team = (n: number) => ({
    actionCard: {
      kind: "team_proposal",
      state: "pending",
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      params: {
        agents: Array.from({ length: n }, (_, i) => ({
          name: `Ag${i}`,
          role: `Papel ${i}`,
          appearance: i === 0 ? { color: "teal", eyes: "dots", accessory: "hat" } : null,
        })),
      },
    },
  });
  const three = await decisionOfCard("o1", "ag1", "m2", team(3));
  expect(three).toMatchObject({
    kind: "team",
    lines: ["3 agentes", "Ag0 · Papel 0", "Ag1 · Papel 1", "Ag2 · Papel 2"],
    look: { color: "teal", eyes: "dots", accessory: "hat" },
  });
  const five = await decisionOfCard("o1", "ag1", "m2", team(5));
  expect(five?.lines).toEqual(["5 agentes", "Ag0 · Papel 0", "Ag1 · Papel 1", "+3 outros"]);
});

test("'seen' closes it on the Charm and keeps it from being sent again, even after it reconnects", async () => {
  const { decisionOfApproval, showDecision, decide, session, sent, approved, ws } = setup({ decisions2: true });
  const long = approval({ params: { language: "bash", code: `echo ${"a".repeat(MAX_BODY)}` } });
  const s = session();
  showDecision(ws, s, decisionOfApproval(long));
  await decide(ws, s, "a1", { seen: true });
  expect(sent.at(-1)).toEqual({ type: "decided", id: "a1", ok: true, text: "" });
  expect(approved).toEqual([]);
  // A new connection of the same Charm: what it has seen stays quiet; another request still shows.
  const again = session();
  showDecision(ws, again, decisionOfApproval(long));
  expect(again.decisions.size).toBe(0);
  showDecision(ws, again, decisionOfApproval({ ...long, id: "a2" }));
  expect(again.decisions.has("a2")).toBe(true);
});

test("a choice must be one of the options shown, and goes to the kind's own handler", async () => {
  const picked: number[] = [];
  const sent: Record<string, unknown>[] = [];
  const decisions = createGadgetDecisions<object, DecisionSession>({
    db: fakeDb(),
    pubsub: {} as never,
    log,
    send: (_ws, frame) => void sent.push(frame),
    handlers: {
      question: async (_call, _d, answer) => {
        picked.push((answer as { choice: number }).choice);
        return "Enviado";
      },
    },
  });
  const s: DecisionSession = {
    gadget: { id: "g1", userId: "u1", orgId: "o1" } as GadgetRow,
    decisions: new Map(),
    decides: true,
    decisions2: true,
    steps: false,
  };
  s.decisions.set("q1", { id: "q1", kind: "question", options: ["Sim", "Não"] } as unknown as GadgetDecision);
  await decisions.decide({}, s, "q1", { choice: 5 });
  expect(picked).toEqual([]);
  expect(sent.at(-1)).toMatchObject({ ok: false });
  await decisions.decide({}, s, "q1", { choice: 1 });
  expect(picked).toEqual([1]);
  expect(sent.at(-1)).toEqual({ type: "decided", id: "q1", ok: true, text: "Enviado" });
});

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

test("only a Charm that announces decisions2 in its hello is sent the new fields", async () => {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const { orgId } = await seedOrg(b);
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  if (!user) throw new Error("no user");
  const deps = { db: t.db, pubsub: t.adapters.pubsub, publicUrl: t.config.PUBLIC_URL };
  const started = await startGadgetPairing(deps, { model: "Test", firmware: "0.21.0" }, "203.0.113.41");
  await confirmGadgetPairing(deps, user.id, orgId, started.userCode);
  const { token } = (await pollGadgetPairing(
    { ...deps, now: () => new Date(Date.now() + 5_000) },
    started.deviceCode,
  )) as { token: string };
  const sockets = createGadgetSockets({
    db: t.db,
    pubsub: t.adapters.pubsub,
    voice: () => undefined,
    voiceOut: () => null,
    log: createLogger("error"),
  });
  const hello = async (features?: string[]) => {
    const ws = {
      data: { kind: "gadget", session: null } as GadgetSocketData,
      readyState: 1,
      send: () => undefined,
      close: () => undefined,
    } as unknown as Parameters<typeof sockets.open>[0];
    sockets.open(ws);
    await sockets.message(ws, JSON.stringify({ type: "hello", token, firmware: "0.22.0", features }));
    return ws.data.session?.decisions2;
  };
  expect(await hello()).toBe(false);
  expect(await hello(["find"])).toBe(false);
  expect(await hello(["find", "decisions2"])).toBe(true);
});
