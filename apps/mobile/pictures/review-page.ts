import type {
  AccessInput,
  Agent,
  AgentDetail,
  AgentForYouItem,
  AgentStatus,
  ApiClient,
  BrowserHandoff,
  ConnectorDef,
  Memory,
} from "@agenteschat/client";
import {
  CATALOG,
  type FakeState,
  fakeAgentEmailOf,
  fakeBrowserOf,
  fakeMachinesOf,
  LODI_ID,
  NOW,
  ORG_ID,
} from "../../web/test/fake-api";
import { fakeVoiceCalls } from "../../web/test/fakes/calls";
import { POSTS } from "./review-posts";
import { SHOP } from "./review-screens";

/**
 * An agent's own page with everything it can hold (local review only): what each one does in Duda's words, the
 * workspace's apps at their levels, a computer that works, rests or asks for help, a month of its own, and the right
 * hand. Stands on the team at work (`crew`).
 */

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const DAY = 24 * 60;
const ENTREGAS = "00000000-0000-4000-8000-0000000000e1";

const DOES: Record<string, string> = {
  luma:
    "Responde os clientes no WhatsApp e no e-mail, sempre no mesmo dia e com o nome da pessoa.\n\nSe alguém pedir desconto acima de 10% ou reclamar duas vezes do mesmo pedido, me chama antes de responder.",
  tito:
    "Cuida do site da loja. Corrige o que quebra, publica as mudanças pequenas sozinho e abre um PR para eu revisar quando mexe em pagamento ou frete.\n\nTesta no celular antes de dizer que está pronto e me conta o que mudou em uma frase.\n\n- Nunca publica às sextas depois das 17h\n- Guarda uma foto do antes e do depois",
  flor: "Pesquisa os assuntos da semana e escreve o blog, com três fontes em cada texto.",
  otto: "Fecha as contas do mês, confere os boletos e avisa quando algo vence em três dias.",
  mel: "Planeja as campanhas, escreve as legendas e deixa tudo pronto para eu só aprovar.",
  nilo: "Junta as vendas do site e da loja, conta o que mudou na semana e explica o porquê.",
  iris: "Procura referências e monta as vitrines.",
};

/** Whose each one is: Duda's, the ones in the pictures; João's and Ana's, the rest. */
const OWNER: Record<string, string> = { bento: "u-joao", gil: "u-joao", cora: "u-ana", davi: "u-ana", lia: "u-ana" };

const PLAN: Agent["brain"] = {
  kind: "claude_code",
  model: "Opus 5.6",
  computer: "Mac do ateliê",
  account: "Claude do ateliê",
  usage: {
    windows: [
      { kind: "five_hour", usedPercent: 34, resetsAt: ago(-150) },
      { kind: "seven_day", usedPercent: 48, resetsAt: ago(-3 * DAY) },
    ],
    source: "turn",
    at: ago(2),
  },
};

const memory = (id: string, agentId: string, kind: Memory["kind"], text: string, more: Partial<Memory> = {}): Memory => ({
  id,
  agentId,
  kind,
  text,
  source: "Written by Duda in #entregas · Oct 12",
  origin: { by: "person", name: "Duda Melo", channel: "entregas", at: ago(2 * DAY) },
  uses: 4,
  lastUsedAt: ago(90),
  pinned: false,
  archived: false,
  lowTrust: false,
  verified: true,
  supersedes: null,
  editedByUserId: null,
  updatedAt: ago(2 * DAY),
  ...more,
});

/** The team as it stands on its members' own pages. */
export function pageTeam(state: FakeState): FakeState {
  state.voiceCalls = fakeVoiceCalls({ agentCalls: true });
  state.agents = state.agents.map((a) => ({
    ...a,
    ...(a.builtin ? {} : { ownerUserId: OWNER[a.id] ?? "u-walter", instructions: DOES[a.id] ?? "" }),
    ...(a.id === "tito" ? { brain: PLAN } : {}),
    ...(a.id === "mel" ? { audience: { mode: "people" as const, userIds: ["u-ana", "u-bia"] } } : {}),
  }));
  state.memories = [
    memory("mm-1", "tito", "preference", "Duda gosta de ver uma foto do antes e do depois.", { pinned: true }),
    memory("mm-2", "tito", "lesson", "Cupom antigo zerava o frete: conferir os dois juntos.", { learned: true }),
    memory("mm-3", "tito", "fact", "A loja publica pela manhã, de segunda a quinta."),
    memory("mm-4", "luma", "preference", "Chamar a cliente pelo nome e assinar como Luma, do ateliê."),
    ...state.memories.filter((m) => state.agents.some((a) => a.id === m.agentId)),
  ];
  const s = state.agentStatuses?.find((x) => x.agentId === "otto");
  if (s) Object.assign(s, { working: false, activeAt: ago(6) });
  for (const [id, minutes] of [
    ["luma", 9 * 60],
    ["mel", 47],
  ] as const) {
    const rests = state.agentStatuses?.find((x) => x.agentId === id);
    if (rests) Object.assign(rests, { activeAt: ago(minutes) } satisfies Partial<AgentStatus>);
  }
  // Tito's own request, for a merge, waits beside his work.
  const mail = state.approvals.find((a) => a.id === "ap-nota");
  if (mail) {
    const title = "Fazer o merge do PR #131";
    state.approvals.push({
      ...mail,
      id: "ap-131",
      runId: "run-131",
      agentId: "tito",
      channelId: ENTREGAS,
      title,
      why: "Corrige o cupom que zerava o frete. Os testes passaram e a prévia está no ar.",
      detail: "Corrige o cupom que zerava o frete. Os testes passaram e a prévia está no ar.",
      params: { action: "other", summary: title, details: "" },
      createdAt: ago(53),
    });
  }
  return state;
}

const app = (id: string, label: string, file: string, brandColor: string | null, own = false): ConnectorDef => ({
  id,
  label,
  category: "docs",
  kind: "remote_mcp",
  description: "",
  auth: ["oauth", "api_key"],
  oauthConfigured: true,
  available: true,
  serverUrl: `https://${id}.example.com/mcp/oauth`,
  iconUrl: `/${own ? "brands" : "connectors"}/${file}.svg`,
  brandColor,
  scopes: [],
  tools: [],
});

/** The workspace's apps: who uses each whole, and who only reads it. */
const APPS: { def: ConnectorDef; whole: string[]; reads: string[] }[] = [
  { def: app("google-sheets", "Google Sheets", "googlesheets", "#34A853"), whole: ["nilo", "otto"], reads: ["tito"] },
  { def: app("mercadopago", "Mercado Pago", "mercadopago", "#00B1EA"), whole: [], reads: ["tito", "nilo", "otto"] },
  { def: app("vercel", "Vercel", "vercel", null), whole: ["tito"], reads: [] },
  { def: app("whatsapp", "WhatsApp", "whatsapp", "#25D366"), whole: ["luma"], reads: [] },
  { def: app("instagram", "Instagram", "instagram", null), whole: ["mel"], reads: ["flor"] },
  { def: app("canva", "Canva", "canva", null, true), whole: ["mel"], reads: [] },
  { def: app("notion", "Notion", "notion", null), whole: ["flor"], reads: ["mel", "tito", "luma"] },
];

const WORDS: Record<string, string> = {
  list_tickets: "Listar",
  get_ticket: "Abrir um item",
  create_ticket: "Criar",
  close_ticket: "Alterar",
  delete_customer: "Apagar",
};

/** A month of an agent's own: quiet weekends, and never the same day twice. */
const BUSY: Record<string, number> = { tito: 9, luma: 21, flor: 4, otto: 6, mel: 7, nilo: 8, iris: 3 };
function monthOf(agentId: string): Pick<AgentDetail, "runsThisMonth" | "failuresThisMonth" | "runsByDay"> {
  const most = BUSY[agentId] ?? 2;
  const runsByDay = Array.from({ length: NOW.getUTCDate() }, (_, i) => {
    const day = i + 1;
    const weekend = [0, 6].includes(new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), day)).getUTCDay());
    const share = weekend ? 0.15 : 0.35 + ((day * 37 + agentId.length * 11) % 66) / 100;
    return { day, runs: Math.round(most * share), failed: day === 6 ? 1 : 0 };
  }).map((d) => ({ ...d, failed: Math.min(d.failed, d.runs) }));
  return {
    runsByDay,
    runsThisMonth: runsByDay.reduce((sum, d) => sum + d.runs, 0),
    failuresThisMonth: runsByDay.reduce((sum, d) => sum + d.failed, 0),
  };
}

const DID: Record<string, AgentForYouItem[]> = {
  tito: [
    ["fi-1", "Entrega grátis no checkout", "document", 160],
    ["fi-2", "Antes e depois do carrinho", "image", 54],
    ["fi-3", "Erros da versão 2.4", "report", DAY + 40],
  ].map(([id, title, kind, minutes]) => ({
    type: "file",
    at: ago(minutes as number),
    file: { id, title, kind, channelId: ENTREGAS, threadId: null } as Extract<AgentForYouItem, { type: "file" }>["file"],
  })),
};

/** Who asks for a hand on their screen: Otto, stopped at the carrier's sign-in. */
const HELP: BrowserHandoff = {
  id: "h-otto",
  agentId: "otto",
  runId: null,
  machineId: "m-atelie",
  screen: "desktop",
  kind: "ask",
  instructions: "Entre no site da transportadora com a senha da loja",
  status: "pending",
  requestedForUserId: "u-walter",
  controllerUserId: null,
  note: null,
  expiresAt: ago(-24),
  createdAt: ago(6),
  resolvedAt: null,
};

/** The page's server: computers, apps, months, email. What it wraps is wrapped before the first read. */
export async function pageServes(api: ApiClient, state: () => FakeState | null) {
  const catalog = {
    ...CATALOG,
    connectors: [...CATALOG.connectors.filter((d) => !APPS.some((x) => x.def.id === d.id)), ...APPS.map((x) => x.def)],
  };
  api.connectors.catalog = async () => catalog;
  // What tells the app these calls are its own: nobody is called in these pictures.
  Object.assign(api.calls ?? {}, { addAgent: async () => ({}) });
  const detail = api.agents.detail.bind(api.agents);
  api.agents.detail = async (orgId, agentId) => ({ ...(await detail(orgId, agentId)), ...monthOf(agentId) });
  api.agentForYou = { get: async (_orgId, agentId) => ({ items: DID[agentId] ?? [], monthCount: 0 }) };
  const picture = api.desktop.picture;
  api.desktop.picture = async (orgId, agentId, seat) =>
    agentId === "mel"
      ? { picture: { ...POSTS, capturedAt: ago(47) }, reason: null }
      : agentId === "otto"
        ? { picture: { ...SHOP, capturedAt: ago(6) }, reason: null }
        : agentId === "luma"
          ? { picture: null, reason: "stopped" }
          : picture(orgId, agentId, seat);
  const team = (state()?.agents ?? []).filter((a) => !a.builtin).map((a) => ({ id: a.id, name: a.name }));
  fakeMachinesOf.get(api)?.pair({
    id: "m-atelie",
    name: "Mac do ateliê",
    os: "linux",
    agents: team,
    pairedBy: { id: "u-walter", name: "Duda Melo" },
  } as never);
  const browser = fakeBrowserOf.get(api);
  for (const { id } of team)
    browser?.desktops.set(id, {
      available: true,
      reason: null,
      running: ["tito", "nilo", "mel", "otto"].includes(id),
      canControl: true,
    });
  browser?.handoffs.set(HELP.id, HELP);
  fakeAgentEmailOf.get(api)?.on("@atelie.example.com");

  const agents = [...team.map((a) => a.id), LODI_ID];
  for (const { def, whole, reads } of APPS) {
    const made = await api.customConnectors.connect(ORG_ID, {
      serverUrl: def.serverUrl,
      label: def.label,
      returnTo: "/",
      initialAgentIds: agents.filter((id) => whole.includes(id)),
    });
    if (made.status !== "connected") continue;
    const { id, tools } = made.server;
    await api.customConnectors.saveTools(ORG_ID, id, {
      label: def.label,
      tools: tools.map((x) => ({ name: x.name, access: x.level ?? "read", label: WORDS[x.name] ?? x.name })),
    } as Parameters<ApiClient["customConnectors"]["saveTools"]>[2]);
    for (const agentId of reads) readers.set(agentId, [...(readers.get(agentId) ?? []), id]);
  }
  for (const agentId of agents) {
    const held = await api.access.get(ORG_ID, agentId);
    const input: AccessInput = {
      all: false,
      connectors: {
        ...Object.fromEntries(held.connectors.filter((c) => c.state === "granted").map((c) => [c.connectionId, true])),
        ...(agentId === "tito" ? { "conn-gh": true as const } : {}),
      },
      scopes: [
        ...["context:read", "memory:write", "drive:write", "issues:write", "skills:read"].map((scope) => ({
          connectionId: null,
          scope,
        })),
        ...(readers.get(agentId) ?? []).map((id) => ({ connectionId: id, scope: `custom:${id}:read` })),
      ],
      tools: { allow: [], deny: [] },
    };
    await api.access.set(ORG_ID, agentId, input);
  }
  readers.clear();
  return {};
}
const readers = new Map<string, string[]>();
