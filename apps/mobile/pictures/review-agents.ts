import type {
  Agent,
  AgentStatus,
  ApiClient,
  Approval,
  EndedTask,
  ManagedTask,
  TaskNow,
  WorkingRun,
} from "@agenteschat/client";
import { NOW, type FakeState } from "../../web/test/fake-api";
import type { FakeSocket } from "../../web/test/fake-socket";
import { SHOP } from "./review-screens";

/**
 * Agentes on a busy afternoon (local review only): some at work, each in its own way, two that ask, departments, two put
 * away. `crewGoesOn` is the same team with the work going on by itself, so what the strip does can be filmed.
 */

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const ENTREGAS = "00000000-0000-4000-8000-0000000000e1";
const MARKETING = "00000000-0000-4000-8000-0000000000e2";
const ATENDIMENTO = "00000000-0000-4000-8000-0000000000e3";
const VENDAS = "00000000-0000-4000-8000-0000000000e7";

const MORE = [
  ["iris", "Íris", "Design", { color: "sky", accessory: "beanie", eyes: "happy" }],
  ["bento", "Bento", "Logística", { color: "amber", accessory: "headset", eyes: "round" }],
  ["gil", "Gil", "Compras", { color: "teal", accessory: "headphones", eyes: "dots" }],
  ["cora", "Cora", "Recursos humanos", { color: "rose", accessory: "flower", eyes: "happy" }],
  ["davi", "Davi", "Jurídico", { color: "graphite", eyes: "wide" }],
  ["lia", "Lia", "Eventos e oficinas", { color: "violet", eyes: "round" }],
] as const;

const now = (tool: string, detail: string | null, more: Partial<TaskNow> = {}): TaskNow => ({
  tool,
  detail,
  connector: null,
  service: null,
  serviceIcon: null,
  at: ago(0),
  ...more,
});

type Job = Partial<ManagedTask> & { agentId: string; label: string; minutes: number; says?: string };

const JOBS: Job[] = [
  {
    agentId: "tito",
    label: "Cupom que zera o frete",
    says: "Corrigindo o cupom que zera o frete",
    channelId: ENTREGAS,
    channelName: "entregas",
    minutes: 12,
    now: now("browser_do", "loja.example.com/carrinho"),
    plan: { done: 9, total: 14 },
    steps: 21,
  },
  {
    agentId: "flor",
    label: "Cardápio de dezembro",
    says: "Escrevendo o cardápio de dezembro",
    channelId: MARKETING,
    channelName: "marketing",
    minutes: 3,
    now: now("create_artifact", "Cardápio de dezembro"),
    plan: { done: 4, total: 9 },
    steps: 6,
  },
  {
    agentId: "nilo",
    label: "Fechar as vendas de novembro",
    channelId: VENDAS,
    channelName: "vendas",
    minutes: 26,
    now: now("run_code", "python fechamento.py --mes 11"),
    steps: 11,
  },
  {
    agentId: "iris",
    label: "Referências para a vitrine",
    channelId: MARKETING,
    channelName: "marketing",
    minutes: 1,
    now: now("browser_open", "vitrines.example.com/natal"),
    steps: 2,
  },
  {
    agentId: "gil",
    label: "Estoque baixo",
    channelId: "routine-gil",
    channelName: null,
    background: true,
    routine: { id: "rt-9", name: "Conferir o estoque" },
    minutes: 5,
    now: now("google_sheets_append", null, { connector: "Google Sheets", service: "google_sheets" }),
    steps: 4,
  },
];

const taskOf = ({ minutes, says: _, ...job }: Job): ManagedTask => ({
  runId: `w-${job.agentId}`,
  channelId: MARKETING,
  channelKind: "channel",
  channelName: null,
  threadId: null,
  status: "running",
  startedAt: ago(minutes),
  createdAt: ago(minutes),
  background: false,
  routine: null,
  plan: null,
  requester: { userId: "u-walter", name: "Duda Melo" },
  brain: "model",
  machine: null,
  now: null,
  steps: 0,
  pendingMessageIds: [],
  canStop: true,
  ...job,
});

const statusOf = (job: Job): AgentStatus => ({
  agentId: job.agentId,
  presence: "online",
  working: true,
  activeAt: ago(0),
  status: {
    by: job.says ? "self" : "auto",
    text: job.says ?? null,
    kind: job.says ? null : "coding",
    subject: null,
    emoji: null,
    icon: null,
    until: null,
  },
  work: {
    state: "working",
    ask: null,
    since: ago(job.minutes),
    runId: `w-${job.agentId}`,
    channelId: job.background ? null : (job.channelId ?? null),
    channelKind: "channel",
    channelName: job.channelName ?? null,
    threadId: null,
    messageId: null,
    forAgentId: null,
    routine: job.background === true,
    count: 1,
  },
});

/** Who is on the team, in which department, what waits on me and who works (`jobs`). */
export function crew(state: FakeState, jobs: Job[] = JOBS): FakeState {
  const [seed] = state.agents;
  if (!seed) return state;
  const right = state.agents.filter((a) => a.builtin);
  state.agents = [
    ...state.agents.filter((a) => !a.builtin),
    ...MORE.map(
      ([id, name, role, appearance]) =>
        ({ ...seed, id, name, handle: id, role, appearance, instructions: "" }) as Agent,
    ),
    ...right,
  ];
  state.agentGroups = [
    { id: "g-atende", name: "Atendimento", agentIds: ["luma", "bento"], color: "rose" },
    { id: "g-mkt", name: "Marketing", agentIds: ["mel", "flor", "iris"], color: "indigo" },
    { id: "g-fin", name: "Financeiro e compras", agentIds: ["otto", "nilo", "gil"], color: "amber" },
  ];
  state.former = [
    { id: "zeca", name: "Zeca", role: "Fotos", appearance: { color: "teal", eyes: "sleepy" }, deleted: false },
    { id: "nina", name: "Nina", role: "Pesquisa", appearance: { color: "rose", eyes: "dots" }, deleted: false },
  ] as FakeState["former"];
  const base = state.approvals.find((a) => a.id === "ap-131");
  const kept = state.approvals.filter((a) => a.id === "ap-g1" || a.id === "ap-g2" || a.id === "ap-g3");
  const title = "Enviar o e-mail com a nota para a Helena";
  const mail = base && {
    ...base,
    id: "ap-nota",
    runId: "run-nota",
    agentId: "luma",
    channelId: ATENDIMENTO,
    messageId: null,
    title,
    why: "Ela pediu a segunda via hoje cedo, e a nota já está anexada.",
    detail: "Ela pediu a segunda via hoje cedo, e a nota já está anexada.",
    params: { action: "other", summary: title, details: "" },
    createdAt: ago(2),
  };
  state.approvals = [...(mail ? [mail as Approval] : []), ...kept];
  state.notifications = (state.notifications ?? []).filter((n) => n.kind !== "agent_question");
  state.taskManager = { tasks: jobs.map(taskOf), ended: [], activity: {}, doneToday: 7 };
  state.agentStatuses = state.agents.map((a) => {
    const job = jobs.find((j) => j.agentId === a.id);
    return job
      ? statusOf(job)
      : { agentId: a.id, presence: "online" as const, working: false, status: null, activeAt: ago(90), work: null };
  });
  return state;
}

const runOf = (t: ManagedTask): WorkingRun =>
  ({
    runId: t.runId,
    agentId: t.agentId,
    channelId: t.channelId,
    channelKind: t.channelKind,
    channelName: t.channelName,
    threadId: null,
    status: t.status,
    startedAt: t.startedAt,
    createdAt: t.createdAt,
    label: t.label,
    background: t.background,
  }) as WorkingRun;

/** The team's server: who works comes from the task manager's own list, and Tito's screen has a picture. */
export function crewApi(api: ApiClient, state: () => FakeState | null) {
  api.working = {
    ...(api.working as NonNullable<ApiClient["working"]>),
    list: async () => (state()?.taskManager?.tasks ?? []).map(runOf),
  };
  const desktop = api.desktop.picture;
  api.desktop.picture = async (orgId, agentId, seat) =>
    agentId === "tito"
      ? { picture: { ...SHOP, capturedAt: new Date(NOW.getTime() + 60_000).toISOString() }, reason: null }
      : agentId === "iris"
        ? { picture: null, reason: "stopped" }
        : desktop(orgId, agentId, seat);
}

/** The work going on: steps done, a tool changed, one that ends, one that starts, one that comes to ask. */
export function crewGoesOn(state: () => FakeState | null, socket: FakeSocket) {
  const at = (seconds: number, what: () => void) => setTimeout(what, seconds * 1000);
  const heard = () => socket.push({ type: "event", scope: "org", event: { type: "agent.status" } } as never);
  const task = (id: string) => state()?.taskManager?.tasks.find((t) => t.agentId === id);
  const change = (id: string, to: Partial<ManagedTask>) => Object.assign(task(id) ?? {}, to);
  const rests = (id: string) => {
    const mine = state()?.agentStatuses?.find((s) => s.agentId === id);
    if (mine) Object.assign(mine, { working: false, status: null, work: null });
  };
  at(9, () => change("tito", { plan: { done: 10, total: 14 }, steps: 22 }));
  at(12, () => {
    change("flor", { plan: { done: 5, total: 9 }, steps: 7, now: now("web_search", "panetone artesanal") });
  });
  // Nilo's run ends: his card says so and stays.
  at(16, () => {
    const s = state();
    const mine = task("nilo");
    if (!s?.taskManager || !mine) return;
    s.taskManager.tasks = s.taskManager.tasks.filter((t) => t !== mine);
    const { runId, agentId, channelId, channelKind, channelName, threadId, label, background, routine } = mine;
    s.taskManager.ended.unshift({
      runId,
      agentId,
      channelId,
      channelKind,
      channelName,
      threadId,
      label,
      background,
      routine,
      startedAt: mine.startedAt,
      finishedAt: new Date().toISOString(),
      status: "done",
      stoppedBy: null,
    } satisfies EndedTask);
    rests("nilo");
    heard();
  });
  // Mel starts: her card comes in at the end.
  at(22, () => {
    const s = state();
    if (!s?.taskManager) return;
    const job: Job = {
      agentId: "mel",
      label: "Legendas da campanha",
      says: "Escrevendo as legendas da campanha",
      channelId: MARKETING,
      channelName: "marketing",
      minutes: 0,
      steps: 1,
    };
    s.taskManager.tasks.push(taskOf(job));
    const mine = s.agentStatuses?.find((x) => x.agentId === "mel");
    if (mine) Object.assign(mine, statusOf(job));
    heard();
  });
  at(28, () => change("tito", { plan: { done: 12, total: 14 }, steps: 25, now: now("run_code", "bun test carrinho") }));
}
