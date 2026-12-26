import type {
  Agent,
  ApiClient,
  AppNotification,
  Approval,
  CodingTask,
  Message,
  MessagePin,
  OrgSummary,
  WorkingRun,
} from "@agenteschat/client";
import * as Notifications from "expo-notifications";
import { views } from "../../web/stories/chat/album";
import { lineOf } from "../../web/stories/chat/open-page";
import {
  type FakeState,
  fakeDashboardsOf,
  fakeLiveOf,
  NOW,
  ORG_ID,
  seedDm,
  withChatPrefs,
  withRightHand,
} from "../../web/test/fake-api";
import type { FakeSocket } from "../../web/test/fake-socket";
import { FIXED_FILES, fixSteps, withSessions } from "../../web/test/fakes/coding";
import { notification } from "../../web/test/fakes/notifications";
import { drawGallery } from "./gallery";
import { crew, crewApi, crewGoesOn } from "./review-agents";
import { drive } from "./review-drive";
import { files } from "./review-files";
import { pageServes, pageTeam } from "./review-page";
import { FACES } from "./review-faces";
import type { World } from "./worlds";

const DAY = 24 * 60;
const ENTREGAS = "00000000-0000-4000-8000-0000000000e1";
const MARKETING = "00000000-0000-4000-8000-0000000000e2";
const ATENDIMENTO = "00000000-0000-4000-8000-0000000000e3";
const ARTES = "00000000-0000-4000-8000-0000000000e4";
const BOMDIA = "00000000-0000-4000-8000-0000000000e5";
const GERAL = "00000000-0000-4000-8000-0000000000e6";
const VENDAS = "00000000-0000-4000-8000-0000000000e7";
const ESTOQUE = "00000000-0000-4000-8000-0000000000e8";
const SITE = "00000000-0000-4000-8000-000000000021";
const me = { type: "person", id: "u-walter" } as const;
const joao = { type: "person", id: "u-joao" } as const;
const ana = { type: "person", id: "u-ana" } as const;
const by = (id: string) => ({ type: "agent", id }) as const;

const TEAM = [
  ["luma", "Luma", "Atendimento", { color: "rose", accessory: "headset", eyes: "round" }],
  ["tito", "Tito", "Dev", { color: "green", accessory: "headphones", eyes: "round" }],
  ["flor", "Flor", "Pesquisa e blog", { color: "violet", accessory: "flower", eyes: "dots" }],
  ["otto", "Otto", "Financeiro", { color: "amber", eyes: "round" }],
  ["mel", "Mel", "Marketing", { color: "indigo", accessory: "beanie", eyes: "round" }],
  ["nilo", "Nilo", "Dados", { color: "teal", eyes: "wide" }],
] as const;

/** A request in the agent's own words: its title is what the agent said it will do. */
const inWords = (summary: string) => ({
  tool: "request_approval",
  connector: null,
  scope: "approvals:request",
  params: { action: "other", summary, details: "" },
});

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

function team(state: FakeState) {
  const [seed] = state.agents;
  if (!seed) return state;
  state.agents = TEAM.map(
    ([id, name, role, appearance]) => ({ ...seed, id, name, handle: id, role, appearance, instructions: "" }) as Agent,
  );
  const [walter, person] = state.members;
  if (walter && person) {
    state.members = [
      { ...walter, name: "Duda Melo", handle: "duda", image: FACES.duda },
      { ...person, name: "João Reis", image: FACES.joao },
      {
        ...person,
        userId: "u-ana",
        name: "Ana Prado",
        handle: "ana",
        email: "ana@example.com",
        roleIds: [],
        image: FACES.ana,
      },
      {
        ...person,
        userId: "u-bia",
        name: "Bia Lopes",
        handle: "bia",
        email: "bia@example.com",
        roleIds: [],
        image: FACES.bia,
      },
      {
        ...person,
        userId: "u-caio",
        name: "Caio Nunes",
        handle: "caio",
        email: "caio@example.com",
        roleIds: [],
        image: FACES.caio,
      },
    ];
  }
  if (state.me) Object.assign(state.me.user, { name: "Duda Melo", image: FACES.duda });
  state.media = { ...state.media, voiceAvailable: true } as typeof state.media;
  const org = state.me?.organizations[0];
  if (org) org.name = "Ateliê Lagoa";
  withChatPrefs(state, {});
  const base = state.approvals.find((a) => a.id === "ap-merge");
  state.approvals = [];
  state.messages = [];
  const channel = (id: string, name: string, members: { type: "person" | "agent"; id: string }[]) => {
    state.channelMembers[id] = [me, ...members];
    return { id, name, topic: "", visibility: "public" as const, isMember: true, createdAt: ago(9999) };
  };
  const agents = (...ids: string[]) => ids.map(by);
  state.channels = [
    channel(ENTREGAS, "entregas", [...agents("tito", "otto", "nilo"), joao, ana]),
    channel(MARKETING, "marketing", [...agents("mel", "nilo", "flor", "otto"), ana]),
    channel(ATENDIMENTO, "atendimento", [...agents("luma"), ana]),
    channel(ARTES, "artes", [...agents("mel", "otto"), ana]),
    channel(BOMDIA, "bom-dia", [...agents("tito", "flor", "luma"), joao]),
    channel(GERAL, "geral", [...agents("nilo", "mel", "otto", "tito"), joao, ana]),
    channel(VENDAS, "vendas", [...agents("nilo", "otto"), ana]),
    channel(ESTOQUE, "estoque", [...agents("otto", "nilo"), joao]),
  ];
  const say = (id: string, channelId: string, author: Message["author"], body: string, minutes: number, extra = {}) =>
    state.messages.push(
      lineOf(id, channelId, author, body, minutes, {
        agentRunId: author.type === "agent" ? `r-${id}` : null,
        editedAt: null,
        ...extra,
      }),
    );
  const ask = (id: string, agent: string, title: string, why: string, fields: Partial<Approval> = {}) => {
    if (!base) return {};
    state.approvals.push({
      ...base,
      id,
      runId: `run-${id}`,
      agentId: agent,
      title,
      detail: why,
      why,
      ...inWords(title),
      threadId: null,
      canDecide: true,
      createdAt: ago(3),
      ...fields,
    } as Approval);
    return { meta: { approvalId: id, bodyCode: "approval_request", bodyParams: { title } } };
  };

  // Tito's DM
  const dm = seedDm(state, by("tito"), { ago: DAY + 60, body: "A versão 2.4 está no ar para todos os clientes." });
  say("t1", dm, me, "Boa! Fica de olho nela esta noite?", DAY + 58);
  say("t2", dm, by("tito"), "Fico. Se aparecer qualquer erro, eu te chamo.", DAY + 57);
  say("t3", dm, by("tito"), "Bom dia! A 2.4 passou a noite **sem nenhum erro**.", 180);
  say("t4", dm, me, "Dá para colocar entrega grátis no checkout hoje?", 170);
  say(
    "t5",
    dm,
    by("tito"),
    "Dá, e já deixei pronto para você ver:\n\n- Vale em compras a partir de **R$ 150**\n- Aparece no carrinho e no checkout\n- Testes verdes e prévia no ar",
    160,
  );
  say("t6", dm, me, "Ficou ótimo", 6);
  say("t7", dm, me, "Pode seguir então, mas avisa o time quando entrar no ar", 5);

  // entregas
  const before: [string, () => Parameters<typeof say>[2], string, number][] = [
    ["ea", () => joao, "Trocamos a transportadora do Sul. A nova coleta duas vezes por dia.", 3 * DAY + 200],
    [
      "eb",
      () => by("otto"),
      "Anotado. Já refiz as rotas de Curitiba, Joinville e Porto Alegre com ela.",
      3 * DAY + 196,
    ],
    ["ec", () => me, "Quanto muda no prazo?", 3 * DAY + 190],
    ["ed", () => by("otto"), "Um dia a menos em média. Porto Alegre cai de quatro para três dias.", 3 * DAY + 188],
    ["ee", () => me, "Excelente. Avisa isso na página de entrega?", 3 * DAY + 180],
    ["ef", () => by("tito"), "Página atualizada, com os prazos novos por região.", 3 * DAY + 150],
    ["eg", () => by("otto"), "Primeiro dia com a nova transportadora: 34 coletas, nenhuma perdida.", 2 * DAY + 240],
    ["eh", () => joao, "Um cliente de Joinville recebeu em dois dias e elogiou.", 2 * DAY + 180],
    ["ei", () => me, "Que bom. Guarda esse elogio para o site?", 2 * DAY + 176],
    ["ej", () => by("otto"), "Guardei no Drive, na pasta Depoimentos.", 2 * DAY + 174],
  ];
  for (const [id, who, words, at] of before) say(id, ENTREGAS, who(), words, at);
  say(
    "e1",
    ENTREGAS,
    by("otto"),
    "As entregas da semana fecharam com **98% no prazo**. Só duas atrasaram, as duas em Santos.",
    DAY + 90,
  );
  say("e2", ENTREGAS, me, "Ótimo. Manda um cupom para esses dois clientes?", DAY + 87);
  say("e3", ENTREGAS, by("otto"), "Mandei. R$ 20 para cada um, válido até o fim do mês.", DAY + 86);
  say(
    "e4",
    ENTREGAS,
    joao,
    "O frete apareceu zerado em dois pedidos de ontem. Alguém consegue ver antes do almoço?",
    60,
  );
  say("e5", ENTREGAS, by("tito"), "Achei: **o cupom antigo zerava o frete.** Já corrigi e testei.", 54);
  say(
    "e6",
    ENTREGAS,
    by("tito"),
    "Approval request: Fazer o merge do PR #131",
    53,
    ask("ap-131", "tito", "Fazer o merge do PR #131", "Corrige o cupom que zerava o frete"),
  );

  // marketing: a routine that reports through the day
  const report = (n: number, at: number) =>
    say(
      `m${n}`,
      MARKETING,
      by("mel"),
      `**Mais uma assinatura: já são ${n} no mês 🎉**\n\n- **Receita:** + R$ 149 por mês\n- **De onde:** Busca do Google\n- **Plano:** Time, anual\n\nEla conheceu o produto por um artigo do blog, voltou três vezes na mesma semana e assinou pelo celular, na segunda tentativa: o primeiro cartão foi recusado. No ritmo de agora, o mês fecha com 11 assinaturas.`,
      at,
      {
        meta: { routine: { id: "rt-1", name: "Novas assinaturas", runId: `rr-${n}`, noticeId: `m${n}n` } },
      },
    );
  // What the routine itself wrote, which the last post answers ("Ver relatório").
  const wrote =
    "**Assinatura nova**\n\n- Plano Time, anual, R$ 149 por mês\n- Veio da busca do Google\n- Três visitas na mesma semana, a primeira por um artigo do blog\n\nNo mês: 8 assinaturas, 3 a mais que em novembro.";
  const notice = { kind: "routine_handoff", text: wrote, refs: { routineName: "Novas assinaturas" } };
  say("m1", MARKETING, by("nilo"), "O e-mail de Natal abriu **41%**, dez pontos acima do último.", DAY + 30);
  report(6, 300);
  report(7, 200);
  say("m8n", MARKETING, by("mel"), wrote, 71, { meta: { notice } });
  report(8, 70);

  // vendas: a routine that writes the way agents really do, no bold: two short lines, then long paragraphs
  const daily = (n: number, at: number, who: string) =>
    say(
      `v${n}`,
      VENDAS,
      by("nilo"),
      `Total de hoje: ${n} pedidos, R$ ${n * 210} em vendas\n\n🎁 ${who} fechou o kit de Natal com 12 peças\n\nO pedido veio do e-mail de sábado, aberto duas vezes no celular antes da compra. É a terceira compra dela neste ano e a maior até aqui, com frete para Curitiba e entrega combinada para sexta de manhã, antes do almoço da equipe.\n\nNo ritmo de agora, a semana fecha perto de 60 pedidos, 18% acima da anterior. O kit de Natal puxa quase metade das vendas, e o estoque dele dá para mais quatro dias. Se você quiser, peço a reposição ao fornecedor ainda hoje.`,
      at,
      { meta: { routine: { id: "rt-2", name: "Resumo de vendas", runId: `rv-${n}` } } },
    );
  daily(9, 320, "Marina");
  daily(14, 190, "Helena");
  daily(21, 45, "Rosa");

  // estoque: three requests on one card, then a question with choices
  say("s1", ESTOQUE, joao, "Otto, consegue repor as embalagens até sexta?", 34);
  if (base) {
    const group = [
      ["ap-g1", "Pedir 400 caixas pequenas", "Acabam na quinta no ritmo de agora"],
      ["ap-g2", "Pedir 120 rolos de fita", "O fornecedor entrega na quarta"],
      ["ap-g3", "Cancelar o pedido antigo de sacolas", "Veio duplicado no sistema"],
    ] as const;
    for (const [id, title, why] of group)
      state.approvals.push({
        ...base,
        id,
        messageId: "s2",
        runId: "run-s2",
        agentId: "otto",
        title,
        detail: why,
        why,
        ...inWords(title),
        threadId: null,
        canDecide: true,
        createdAt: ago(30),
      } as Approval);
    say("s2", ESTOQUE, by("otto"), "Approval request", 30, {
      meta: { approvalId: "ap-g1", bodyCode: "approval_request", bodyParams: { title: "Pedir 400 caixas pequenas" } },
    });
  }
  say("s3", ESTOQUE, by("nilo"), "Qual fornecedor você prefere para o papel de seda?", 12, {
    meta: {
      question: {
        id: "q-papel",
        agentId: "nilo",
        text: "Qual fornecedor você prefere para o papel de seda?",
        status: "open",
        choices: ["Papelaria Aurora, entrega em 2 dias", "Casa do Papel, mais barato", "Os dois, metade cada"],
        channelId: ESTOQUE,
        threadId: null,
        messageId: "s3",
      },
      why: "Os dois têm a cor certa. A Aurora cobra 12% a mais e entrega antes.",
    },
  });

  say("a1", ATENDIMENTO, by("luma"), "Chegou um pedido de suporte sobre nota fiscal", 66);
  say("r1", ARTES, by("otto"), "Hoje não deu para montar o carrossel da campanha", 220);
  say("b1", BOMDIA, by("flor"), "Bom dia, pessoal! 🍕 Que a segunda seja leve", 250);
  say("g1", GERAL, by("nilo"), "O painel de vendas ganhou o recorte por região", 2 * DAY);
  // geral: a question answered in its thread
  say("g2", GERAL, ana, "Alguém tem uma foto boa do kit de Natal para a página do site?", 95);
  say(
    "g2-1",
    GERAL,
    by("mel"),
    "Tenho seis. A melhor é a do fundo claro com o laço verde, e já deixei ela no tamanho da capa.",
    92,
    {
      threadId: "g2",
    },
  );
  say("g2-2", GERAL, me, "Linda! Usa essa na capa", 90, { threadId: "g2" });
  say("g2-3", GERAL, by("mel"), "Feito. A página já mostra a capa nova.", 88, { threadId: "g2" });
  seedDm(state, by("luma"), { ago: 4, unread: 3, body: "O cliente respondeu: a nota chegou" });
  seedDm(state, by("flor"), { ago: 230, unread: 3, body: "O post de hoje está publicado, com as três fontes" });
  seedDm(state, by("otto"), { ago: 3 * DAY, body: "As contas de dezembro fecharam sem pendência" });
  seedDm(state, { type: "person", id: "u-bia" }, { ago: 2 * DAY, body: "Combinado, te mando até as 18h" });
  for (const c of state.channels) {
    const last = state.messages
      .filter((m) => m.channelId === c.id && !m.threadId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .at(-1);
    if (!last) continue;
    const agent = state.agents.find((a) => a.id === last.author.id);
    Object.assign(c, {
      unreadCount: c.id === ATENDIMENTO ? 1 : 0,
      lastMessage: {
        id: last.id,
        authorType: last.author.type,
        authorId: last.author.id,
        authorName: agent?.name ?? (last.author.id === "u-ana" ? "Ana Prado" : "João Reis"),
        preview: last.body.replaceAll("**", "").split("\n")[0],
        meta: last.meta ?? null,
        createdAt: last.createdAt,
      },
    });
  }
  return state;
}

/** Two requests waiting over the field in entregas (the dock on), the second from another agent. */
function docked(s: FakeState) {
  const state = team(s);
  const base = state.approvals.find((a) => a.id === "ap-131");
  if (base) {
    state.approvals.push({
      ...base,
      id: "ap-cupom",
      runId: "run-cupom",
      agentId: "otto",
      ...inWords("Mandar o cupom de R$ 20 para 2 clientes"),
      title: "Mandar o cupom de R$ 20 para 2 clientes",
      detail: "As duas entregas atrasaram em Santos",
      why: "As duas entregas atrasaram em Santos",
      createdAt: ago(2),
    } as Approval);
    state.messages.push(
      lineOf("e7", ENTREGAS, by("otto"), "Approval request", 50, {
        agentRunId: "r-e7",
        meta: {
          approvalId: "ap-cupom",
          bodyCode: "approval_request",
          bodyParams: { title: "Mandar o cupom de R$ 20 para 2 clientes" },
        },
      }),
    );
  }
  return withChatPrefs(state, { dockRequests: true });
}

/** The home full: four workspaces, favorites, widgets on two boards, agents at work and more conversations than a screen. */
/** The workspace on screen, for what its server keeps of what the person does. */
let mine: FakeState | null = null;
function home(s: FakeState) {
  mine = s;
  const state = withRightHand(team(s));
  const first = state.me?.organizations[0];
  if (state.me && first) {
    const other = (id: string, name: string, accent: string | null, extra: Partial<OrgSummary> = {}) =>
      ({ ...first, id, name, accent, ...extra }) as OrgSummary;
    state.me.organizations = [
      { ...first, accent: "#5b5bd6" },
      other("org-norte", "Estúdio Norte", "#0f9d74"),
      other("org-aurora", "Café Aurora", "#e5484d", { role: "member" }),
      other("org-duda", "Pessoal", null, { mode: "personal" }),
    ];
  }
  state.sidebarView = {
    agentSort: "workspace",
    pins: null,
    favorites: ["agent:luma", "agent:tito", "person:u-bia", "agent:mel", `channel:${ENTREGAS}`, "agent:nilo"],
  };
  const more: [string, string, number][] = [
    ["fornecedores", "O contrato do papel vence dia 30", 60 * 26],
    ["site", "A página de kits está no ar", 60 * 28],
    ["financeiro", "Fechamento de novembro conferido", 60 * 30],
    ["embalagens", "Chegaram as fitas verdes", 60 * 50],
    ["fotos", "Subi as fotos do kit de Natal", 60 * 52],
    ["parcerias", "A Floricultura Jardim topou", 60 * 54],
    ["pos-venda", "Três elogios hoje, zero trocas", 60 * 75],
    ["ideias", "E se o cartão viesse com semente?", 60 * 77],
    ["vitrine", "Montei a vitrine de dezembro", 60 * 80],
    ["cursos", "Turma de laços na sexta às 19h", 60 * 100],
    ["rh", "Férias da Ana confirmadas", 60 * 102],
    ["avisos", "Fechamos mais cedo no dia 24", 60 * 104],
    ["feira", "Estande 14, perto da entrada", 60 * 130],
    ["receitas", "Bolo de fubá da Bia", 60 * 150],
  ];
  more.forEach(([name, body, minutes], i) => {
    const id = `00000000-0000-4000-8000-0000000000${(0x20 + i).toString(16)}`;
    state.channelMembers[id] = [me, joao, ana, ...(i % 2 ? [by("mel")] : [by("nilo"), by("otto")])];
    state.messages.push(lineOf(`h${i}`, id, i % 3 ? ana : joao, body, minutes, {}));
    state.channels.push({
      id,
      name,
      topic: "",
      visibility: i === 10 ? ("private" as const) : ("public" as const),
      isMember: true,
      createdAt: ago(9999),
      unreadCount: i === 1 ? 2 : 0,
      lastMessage: {
        id: `h${i}`,
        authorType: "person",
        authorId: i % 3 ? "u-ana" : "u-joao",
        authorName: i % 3 ? "Ana Prado" : "João Reis",
        preview: body,
        createdAt: ago(minutes),
      },
    } as (typeof state.channels)[number]);
  });
  // The inbox holds what waits for Duda, and what only tells.
  const told = (id: string, kind: AppNotification["kind"], minutes: number, more: Partial<AppNotification>) =>
    notification({ id, kind, createdAt: ago(minutes), updatedAt: ago(minutes), ...more });
  state.notifications = [
    ...state.approvals
      .filter((a) => a.status === "pending" && a.canDecide)
      .map((a) =>
        notification({
          id: `n-${a.id}`,
          kind: "approval",
          waiting: true,
          actors: [by(a.agentId)],
          source: { approvalId: a.id, ...(a.channelId ? { channelId: a.channelId } : {}) },
          latest: { title: a.title, text: a.why ?? "" },
          createdAt: a.createdAt,
          updatedAt: a.createdAt,
        }),
      ),
    told("n-ana", "mention", 12, {
      actors: [{ type: "user", id: "u-ana" }],
      source: { channelId: ATENDIMENTO },
      latest: { text: "@duda a cliente do pedido 4371 pediu para falar com você" },
    }),
    told("n-geral", "thread_reply", 41, {
      actors: [
        { type: "user", id: "u-joao" },
        { type: "agent", id: "nilo" },
      ],
      count: 3,
      source: { channelId: GERAL, threadId: "g2" },
      latest: { text: "Fechado, sexta às 10h" },
    }),
    told("n-bomdia", "routine_finished", 60 * 5, {
      actors: [{ type: "agent", id: "tito" }],
      source: { channelId: BOMDIA },
      latest: { title: "Bom dia da loja", text: "31 pedidos para hoje, 4 com retirada na loja" },
      readAt: ago(60 * 4),
    }),
  ];
  return state;
}

/** The inbox of a busy day: a card of every kind on top, each with a reason as agents write them, and a week of news. */
function inboxDay(state: FakeState, waits = true): FakeState {
  home(state);
  const said: Record<string, string> = {
    "ap-g1": "Restam 52 caixas e saem umas 30 por dia: no ritmo de agora, acabam na quinta de manhã.",
    "ap-g2": "O fornecedor entrega na quarta se o pedido sair hoje até as 17h.",
    "ap-g3":
      "O pedido de 12 de novembro entrou duas vezes no sistema: o segundo chega na sexta, com 300 sacolas que não temos onde guardar. Já falei com a Fornecedora Sul por e-mail e eles aceitam cancelar sem custo, desde que a gente confirme ainda hoje. Se ficar para amanhã, a multa é de 15% do valor, R$ 84. O primeiro pedido não muda, e as 300 sacolas dele cobrem até o fim de janeiro, contando as vendas do Natal.",
    "ap-131": "Corrige o cupom que zerava o frete. Os testes passaram e o João já revisou.",
  };
  for (const a of state.approvals) if (said[a.id]) a.why = said[a.id];
  const n = (id: string, kind: AppNotification["kind"], minutes: number, more: Partial<AppNotification>) =>
    notification({ id, kind, createdAt: ago(minutes), updatedAt: ago(minutes), ...more });
  const person = (id: string) => ({ type: "user", id }) as const;
  const news: AppNotification[] = [
    n("d-ana", "mention", 12, {
      actors: [person("u-ana")],
      source: { channelId: ATENDIMENTO, label: "#atendimento" },
      latest: { text: "@duda a cliente do pedido 4371 pediu para falar com você" },
    }),
    n("d-call", "call_missed", 25, { actors: [person("u-joao")], source: { channelId: GERAL }, latest: {} }),
    n("d-geral", "thread_reply", 41, {
      actors: [person("u-joao"), by("nilo")],
      count: 3,
      source: { channelId: GERAL, threadId: "g2", label: "Reunião de sexta" },
      latest: { text: "Fechado, sexta às 10h" },
    }),
    n("d-kit", "agent_reply", 95, {
      actors: [by("tito")],
      source: { channelId: SITE, label: "#site" },
      latest: { text: "A página de kits está no ar, com frete grátis a partir de R$ 150" },
    }),
    n("d-bomdia", "routine_finished", 60 * 5, {
      actors: [by("tito")],
      source: { channelId: BOMDIA, label: "Bom dia da loja" },
      latest: { title: "Bom dia da loja", text: "31 pedidos para hoje, 4 com retirada na loja" },
      readAt: ago(60 * 4),
    }),
    n("d-bia", "reaction", 60 * 26, {
      actors: [person("u-bia")],
      source: { channelId: GERAL, label: "#geral" },
      latest: { emojis: ["❤️"], text: "Fechamos o ano com 412 kits" },
      readAt: ago(60 * 25),
    }),
    n("d-task", "issue_assigned", 60 * 28, {
      actors: [by("otto")],
      source: { issueId: "128", label: "Conferir as notas de novembro" },
      latest: { title: "Conferir as notas de novembro" },
      readAt: ago(60 * 25),
    }),
    n("d-luma", "mention", 60 * 30, {
      actors: [by("luma")],
      source: { channelId: ATENDIMENTO, label: "#atendimento" },
      latest: { text: "@duda a troca da Helena ficou pronta, posso avisar?" },
      readAt: ago(60 * 25),
    }),
    ...[3, 4, 5, 6].flatMap((day, i) => [
      n(`w-flor-${day}`, "agent_reply", DAY * day + 40, {
        actors: [by("flor")],
        source: { channelId: MARKETING, label: "#marketing" },
        latest: { text: ["Subi o rascunho do post de Natal", "As fotos novas entraram no blog"][i % 2] as string },
        readAt: ago(DAY * day),
      }),
      n(`w-caio-${day}`, "thread_reply", DAY * day + 90, {
        actors: [person("u-caio")],
        source: { channelId: VENDAS, threadId: "g2", label: "Metas de dezembro" },
        latest: { text: "Bati a meta da semana, falta só confirmar dois pedidos" },
        readAt: ago(DAY * day),
      }),
    ]),
    ...[9, 11, 14, 18, 21].map((day) =>
      n(`o-nilo-${day}`, "routine_finished", DAY * day, {
        actors: [by("nilo")],
        source: { channelId: VENDAS, label: "Resumo de vendas" },
        latest: { title: "Resumo de vendas", text: "O relatório da semana está no Drive" },
        readAt: ago(DAY * day - 60),
      }),
    ),
    ...["Fotos do kit aprovadas", "Cupom de Natal no ar"].map((text, i) =>
      n(`f-${i}`, "agent_reply", 60 * (7 + i * 30), {
        actors: [by(i ? "mel" : "otto")],
        source: { channelId: MARKETING, label: "#marketing" },
        latest: { text },
        readAt: ago(60 * (6 + i * 30)),
        doneAt: ago(60 * (6 + i * 30)),
      }),
    ),
  ];
  const asks: AppNotification[] = [
    n("a-papel", "agent_question", 12, {
      waiting: true,
      actors: [by("nilo")],
      source: { channelId: ESTOQUE, questionId: "q-papel", messageId: "s3", label: "#estoque" },
      latest: {
        title: "Qual fornecedor você prefere para o papel de seda?",
        text: "Os dois têm a cor certa. A Aurora cobra 12% a mais e entrega antes.",
      },
    }),
    ...(state.notifications ?? []).filter((x) => x.kind === "approval"),
    n("a-join", "join_request", 130, {
      waiting: true,
      source: { requestId: "jr-1" },
      latest: { title: "Rita Campos", text: "rita@example.com" },
    }),
  ];
  state.notifications = waits ? [...asks, ...news] : news;
  if (!waits) state.approvals = state.approvals.filter((a) => a.status !== "pending" || !a.canDecide);
  return state;
}

/** The same inbox, led by what an agent offered in a conversation: an app to connect, a skill to install, a team. */
function offeredDay(state: FakeState): FakeState {
  inboxDay(state);
  const card = (id: string, action: string, agent: string, minutes: number, channelId: string, more: object) => {
    const { label, ...latest } = more as { label?: string; text: string; agents?: number };
    return notification({
      id,
      kind: "change_request",
      createdAt: ago(minutes),
      updatedAt: ago(minutes),
      waiting: true,
      actors: [by(agent)],
      source: { channelId, messageId: `m-${id}`, agentId: agent, action, ...(label ? { label } : {}) },
      latest,
    } as Partial<AppNotification> & Pick<AppNotification, "id" | "kind">);
  };
  state.notifications = [
    card("k-app", "connect_app", "nilo", 6, VENDAS, {
      label: "Mercado Pago",
      text: "Para conferir os pagamentos de cada pedido sem te perguntar",
    }),
    card("k-skill", "install_skill", "tito", 34, SITE, {
      label: "fotos-de-produto",
      text: "Deixa as fotos do catálogo no mesmo fundo e tamanho",
    }),
    card("k-team", "team_proposal", "mel", 50, MARKETING, { text: "Um time para a feira de março", agents: 3 }),
    ...(state.notifications ?? []),
  ];
  return state;
}

function homeApi(api: ApiClient) {
  const threads = api.threads as unknown as { openByReply(org: string, thread: string, at: string): Promise<void> };
  void threads.openByReply(ORG_ID, "g2", ago(92));
  const boards = fakeDashboardsOf.get(api);
  boards?.addBoard({ id: "b-loja", title: "Loja hoje", audience: "workspace" });
  boards?.addBoard({ id: "b-metas", title: "Metas do mês", audience: "private" });
  if (boards) boards.homeDashboardId = "b-loja";
  boards?.addWidget("b-loja", {
    id: "w-vendas",
    agentId: "nilo",
    title: "Vendas hoje",
    layout: { position: 0, w: 2, h: 2 },
    spec: {
      kind: "kpi",
      prefix: "R$",
      value: 4380,
      delta: { text: "+12%", up: true },
      note: "contra ontem",
      spark: [21, 24, 22, 28, 27, 31, 38],
    },
  });
  boards?.addWidget("b-loja", {
    id: "w-pedidos",
    agentId: "otto",
    title: "Pedidos por dia",
    layout: { position: 1, w: 4, h: 3 },
    spec: {
      kind: "bars",
      labels: ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"],
      values: [12, 18, 15, 21, 26, 31, 14],
      unit: "pedidos",
    },
  });
  boards?.addWidget("b-loja", {
    id: "w-meta",
    agentId: "nilo",
    title: "Meta de dezembro",
    layout: { position: 2, w: 2, h: 2 },
    spec: { kind: "goal", pct: 62, line: "R$ 248 mil de R$ 400 mil", note: "No ritmo" },
  });
  boards?.addWidget("b-loja", {
    id: "w-atrasados",
    agentId: "luma",
    title: "Pedidos atrasados",
    layout: { position: 3, w: 4, h: 2 },
    spec: {
      kind: "list",
      rows: [
        { text: "Pedido 4371", meta: "3 dias", tone: "warn" },
        { text: "Pedido 4402", meta: "2 dias" },
        { text: "Pedido 4410", meta: "1 dia" },
      ],
    },
  });
  const run = (
    agentId: string,
    channelId: string,
    kind: "channel" | "dm",
    name: string | null,
    minutes: number,
    label: string | null = null,
  ) =>
    ({
      runId: `w-${agentId}`,
      agentId,
      channelId,
      channelKind: kind,
      channelName: name,
      threadId: null,
      status: "running",
      startedAt: ago(minutes),
      createdAt: ago(minutes),
      label,
    }) as WorkingRun;
  api.working = {
    ...(api.working as object),
    list: async () => [run("mel", MARKETING, "channel", "marketing", 3), run("nilo", VENDAS, "channel", "vendas", 12)],
  } as unknown as NonNullable<ApiClient["working"]>;
  // Pins a message and lists it, as the server does and as late: the tests' fake has none.
  const pins: MessagePin[] = [];
  const late = () => new Promise((done) => setTimeout(done, 600));
  const mark = (messageId: string, pinned: boolean) => {
    const message = mine?.messages.find((m) => m.id === messageId) as Message;
    message.pinned = pinned;
    return message;
  };
  for (const id of pinnedFirst) {
    const message = mark(id, true);
    pins.push({
      messageId: id,
      channelId: message.channelId,
      threadId: null,
      pinnedByUserId: me.id,
      pinnedAt: ago(9),
      message,
    });
  }
  api.pins = {
    list: async (_orgId, channelId) => {
      if (pinnedFirst.length > 0) await late().then(late);
      return pins.filter((p) => p.channelId === channelId);
    },
    pin: async (_orgId, channelId, messageId) => {
      await late();
      const message = mark(messageId, true);
      const pin = { messageId, channelId, threadId: null, pinnedByUserId: me.id, pinnedAt: ago(0), message };
      pins.unshift(pin);
      return pin;
    },
    unpin: async (_orgId, _channelId, messageId) => {
      await late();
      mark(messageId, false);
      pins.splice(0, pins.length, ...pins.filter((p) => p.messageId !== messageId));
    },
  };
  // What the person read stays read, up to now: the tests' fake only remembers that a conversation was opened.
  const seen = api.dms.markRead;
  api.dms.markRead = async (orgId, channelId) => {
    await seen(orgId, channelId);
    const lastReadAt = new Date().toISOString();
    const c = mine?.channels.find((x) => x.id === channelId);
    if (c) Object.assign(c, { unreadCount: 0, lastReadAt });
    const dm = mine?.dms.find((d) => d.channelId === channelId);
    if (dm) Object.assign(dm, { unread: 0, lastReadAt });
  };
  const unread = { "org-norte": 3, "org-aurora": 12 } as Record<string, number>;
  const ids = ["org-norte", "org-aurora", "org-duda"];
  api.account.unread = async () => ({
    organizations: ids.map((orgId) => ({ orgId, unread: unread[orgId] ?? 0, waiting: 0 })),
  });
}

function starts(state: FakeState, start: OrgSummary["start"]) {
  const first = state.me?.organizations[0];
  if (first) Object.assign(first, { start });
  return state;
}

/**
 * entregas going on while it is open: Otto works and answers, João writes, then a request arrives over the field. The
 * seconds count from the app's connection.
 */
let going: FakeState | null = null;
function goesOn(socket: FakeSocket) {
  const state = going;
  if (!state) return;
  const event = (what: object) =>
    socket.push({ type: "event", channelId: ENTREGAS, event: { channelId: ENTREGAS, threadId: null, ...what } });
  const post = (id: string, author: Message["author"], body: string, extra: Partial<Message> = {}) => {
    const message = {
      ...lineOf(id, ENTREGAS, author, body, 0, { agentRunId: null, editedAt: null, ...extra }),
      createdAt: new Date().toISOString(),
    };
    state.messages.push(message);
    event({ type: "message.created", messageId: id, message, agentRunId: message.agentRunId });
  };
  const at = (seconds: number, what: () => void) => setTimeout(what, seconds * 1000);
  const run = { agentId: "otto", runId: "r-live" };
  at(12, () => event({ type: "agent.run", ...run, status: "running" }));
  at(15, () => event({ type: "agent.typing", ...run }));
  at(17, () => {
    post(
      "lv1",
      by("otto"),
      "Conferi os dois pedidos: **a diferença do frete dá R$ 36,40.** Posso cobrir com o saldo de cortesia, sem custo para os clientes.",
      { agentRunId: run.runId },
    );
    event({ type: "run.finished", ...run, status: "done" });
  });
  at(22, () => post("lv2", joao, "Pode cobrir. E avisa os dois, por favor"));
  at(27, () => {
    const base = state.approvals.find((a) => a.id === "ap-131");
    if (!base) return;
    const title = "Avisar os 2 clientes por e-mail";
    const why = "Conta do frete e do valor devolvido";
    const approval = {
      ...base,
      id: "ap-live",
      runId: "run-live",
      agentId: "otto",
      ...inWords(title),
      title,
      detail: why,
      why,
      createdAt: new Date().toISOString(),
    } as Approval;
    state.approvals.push(approval);
    event({ type: "approval.created", approval });
    post("lv3", by("otto"), `Approval request: ${title}`, {
      meta: { approvalId: "ap-live", bodyCode: "approval_request", bodyParams: { title } },
    });
  });
}

/** entregas while Mel reads the web for an answer: her sites come one after the other, then the answer. */
let reading: FakeState | null = null;
const READ: [number, string, "open" | "done" | "failed"][] = [
  [0, "www.correios.com.br", "open"],
  [0, "www.jadlog.com.br", "open"],
  [2, "www.correios.com.br", "done"],
  [2, "blog.melhorenvio.com.br", "open"],
  [2, "www.loggi.com", "open"],
  [4, "www.jadlog.com.br", "failed"],
  [4, "www.loggi.com", "done"],
  [4, "azulcargoexpress.com.br", "open"],
  [6, "blog.melhorenvio.com.br", "done"],
  [6, "azulcargoexpress.com.br", "done"],
];
function readsOn(socket: FakeSocket) {
  const state = reading;
  if (!state) return;
  const event = (what: object) =>
    socket.push({ type: "event", channelId: ENTREGAS, event: { channelId: ENTREGAS, threadId: null, ...what } });
  const run = { agentId: "mel", runId: "r-web" };
  const at = (seconds: number, what: () => void) => setTimeout(what, seconds * 1000);
  at(4, () => {
    event({ type: "agent.run", ...run, status: "running" });
    event({ type: "agent.tool", ...run, tool: "web_fetch", toolUseId: "w" });
  });
  for (const second of [0, 2, 4, 6])
    at(5 + second, () => {
      const looks = READ.filter(([s]) => s === second).map(([, site, how]) => ({ site, state: how }));
      event({ type: "agent.web", ...run, toolUseId: "w", looks });
    });
  at(24, () => {
    const body =
      "Comparei quatro transportadoras. **A Loggi entrega em Curitiba em 2 dias por R$ 18,90**, a mais barata para o kit.";
    const message = {
      ...lineOf("web1", ENTREGAS, by("mel"), body, 0, { agentRunId: run.runId, editedAt: null }),
      createdAt: new Date().toISOString(),
    };
    state.messages.push(message);
    event({ type: "message.created", messageId: "web1", message, agentRunId: run.runId });
    event({ type: "run.finished", ...run, status: "done" });
  });
}

/** Over a phone's network, conversations getting new messages while the list is on screen. */
let calling: FakeState | null = null;
function news(socket: FakeSocket) {
  const state = calling;
  if (!state) return;
  // Something new in each of the two every 16 s, for as long as the walk goes on: each with its own number, and an id
  // of this launch's own, or what an earlier launch saved on the device would be taken for what is still to come.
  const launch = Date.now().toString(36);
  const lines: [number, string, Message["author"], string, string][] = Array.from({ length: 40 }, (_, i) => {
    const n = i + 1;
    const vendas: [Message["author"], string][] = [
      [by("otto"), `Pedido ${100 + n} fechado: um kit de fim de ano com 12 peças. Já separei o papel azul.`],
      [joao, `Pedido ${100 + n} confirmado com o cliente de Curitiba. Ele perguntou se dá para mudar a fita`],
    ];
    const site: [Message["author"], string][] = [
      [by("mel"), `Versão ${n} da página de kits no ar, com as fotos novas e o frete grátis acima de R$ 200.`],
      [ana, `Vi a versão ${n}. Ficou linda! Só falta o botão de presente`],
    ];
    const [who, words] = (i % 2 ? site : vendas)[Math.floor(i / 2) % 2] as [Message["author"], string];
    return [12 + i * 8, i % 2 ? SITE : VENDAS, who, `nw${n}-${launch}`, words];
  });
  for (const [seconds, channelId, author, id, body] of lines)
    setTimeout(() => {
      const createdAt = new Date().toISOString();
      const message = { ...lineOf(id, channelId, author, body, 0, { agentRunId: null, editedAt: null }), createdAt };
      state.messages.push(message);
      // Whoever has the conversation open hears it on its own topic, as from the real server.
      socket.push({
        type: "event",
        channelId,
        event: { type: "message.created", channelId, threadId: null, messageId: id, message, agentRunId: null },
      });
      const last = { authorType: author.type, authorId: author.id, preview: body, body, meta: null, mediaKind: null };
      const row = state.channels.find((c) => c.id === channelId);
      if (row)
        Object.assign(row, {
          unreadCount: (row.unreadCount ?? 0) + 1,
          lastMessage: { ...last, id, authorName: null, createdAt },
        });
      socket.push({
        type: "event",
        scope: "user",
        event: { type: "channel.activity", channelId, threadId: null, message: { id, createdAt, counts: true, last } },
      });
    }, seconds * 1000);
}

/** entregas where the talk went on past Tito's request: `unread` of its eight new messages still to be read. */
function wentOn(s: FakeState, unread = 0) {
  const state = home(s);
  const lines: [Message["author"], string][] = [
    [
      by("otto"),
      "Enquanto isso, conferi as coletas de hoje: as 38 saíram no horário e nenhuma voltou para o depósito.",
    ],
    [joao, "Boa. E a rota nova de Joinville, já dá para saber se compensa?"],
    [
      by("otto"),
      "Compensa. São 22 km a menos por dia e as entregas da tarde chegam antes das 16h. Em um mês são quase 500 km.",
    ],
    [joao, "Então deixa ela fixa"],
    [by("otto"), "Fixa a partir de amanhã. Avisei os dois motoristas e atualizei o mapa da equipe."],
    [by("otto"), "Mais uma coisa: Santos volta ao prazo normal na quinta, com a segunda van."],
    [joao, "Perfeito. Fico mais tranquilo para o fim de semana"],
    [by("otto"), "Eu acompanho no sábado e no domingo e só chamo se algo sair do previsto."],
  ];
  lines.forEach(([who, words], i) =>
    state.messages.push(lineOf(`on${i}`, ENTREGAS, who, words, 46 - i * 5, { agentRunId: null, editedAt: null })),
  );
  const channel = state.channels.find((c) => c.id === ENTREGAS);
  const [last] = lines.slice(-1);
  if (channel && last)
    Object.assign(channel, {
      unreadCount: unread,
      ...(unread ? { lastReadAt: ago(50 - (lines.length - unread) * 5) } : {}),
      lastMessage: {
        id: `on${lines.length - 1}`,
        authorType: "agent",
        authorId: "otto",
        authorName: "Otto",
        preview: last[1],
        meta: null,
        createdAt: ago(11),
      },
    });
  return state;
}

/** Tito's DM with what can't be taken back waiting for a yes: each is approved by a hold on its button. `times` over. */
function holds(s: FakeState, times = 1) {
  const state = home(s);
  const base = state.approvals.find((a) => a.id === "ap-131");
  const actions = { tool: "run_workflow", scope: "github:actions.run", connector: "github" };
  const mail = { tool: "gmail_send_email", scope: "gmail:send", connector: "gmail" };
  const four: [string, object, string, string][] = [
    ["hd1", actions, "Publicar a versão 2.5 para todos", "Testes verdes e prévia aprovada pelo João"],
    ["hd2", mail, "Avisar 214 clientes por e-mail", "Conta da entrega grátis a partir de R$ 150"],
    ["hd3", actions, "Rodar a migração dos pedidos antigos", "Libera o histórico no painel novo"],
    ["hd4", mail, "Responder os três fornecedores", "Confirma as entregas de segunda"],
  ];
  const asks = Array.from({ length: times }, (_, n) =>
    four.map(([id, how, title, why]) => [n ? `${id}n${n}` : id, how, title, why] as (typeof four)[number]),
  ).flat();
  asks.forEach(([id, how, title, why], i) => {
    if (!base) return;
    const at = asks.length - i;
    state.approvals.push({
      ...base,
      ...how,
      id: `ap-${id}`,
      runId: `run-${id}`,
      agentId: "tito",
      channelId: "dm-tito",
      threadId: null,
      messageId: id,
      params: {},
      title,
      detail: why,
      why,
      canDecide: true,
      createdAt: ago(at),
    } as Approval);
    state.messages.push(
      lineOf(id, "dm-tito", by("tito"), "Approval request", at, {
        agentRunId: null,
        editedAt: null,
        meta: { approvalId: `ap-${id}`, bodyCode: "approval_request", bodyParams: { title } },
      }),
    );
  });
  return state;
}

/** A phone with its hands full: from 8 s on the app's own thread stops for 0.6 s at a time, a tenth of a second apart. */
function handsFull() {
  setTimeout(() => {
    const busy = setInterval(() => {
      const until = performance.now() + 600;
      while (performance.now() < until);
    }, 700);
    setTimeout(() => clearInterval(busy), 150_000);
  }, 8000);
}

/**
 * What came in from main, in this team's own words: a question already answered, several files in one message, a
 * picture sent with no words, a switch an agent asks to have turned on, a channel Duda isn't in.
 */
let bringing: FakeState | null = null;
function brought(s: FakeState, style?: "bubbles") {
  const state = home(s);
  bringing = state;
  const line = (id: string, author: Message["author"], words: string, minutes: number, extra: Partial<Message> = {}) =>
    state.messages.push(lineOf(id, ENTREGAS, author, words, minutes, { agentRunId: null, editedAt: null, ...extra }));
  line("br1", by("otto"), "Qual transportadora fica com Santos?", 44, {
    meta: {
      question: {
        id: "q-santos",
        agentId: "otto",
        text: "Qual transportadora fica com Santos?",
        status: "answered",
        answer: "A nova, com a segunda van",
        answeredByUserId: me.id,
        choices: ["A nova, com a segunda van", "A de sempre", "As duas, metade cada"],
      },
      why: "As duas aceitam o volume de dezembro.",
    },
  });
  line("br3", ana, "", 32, {
    meta: { artifacts: [{ id: "capa-natal", title: "capa-natal.png", version: 1, width: 720, height: 450 }] },
  });
  line("br4", me, "Ficou linda", 30);
  const base = state.approvals.find((a) => a.id === "ap-131");
  if (base)
    state.approvals.push({
      ...base,
      id: "ap-liga",
      runId: "run-liga",
      agentId: "otto",
      tool: "request_permission",
      connector: null,
      scope: "",
      title: "Turn on: GitHub",
      detail: "",
      params: { permission: "connector:conn-gh" },
      why: "Vou consultar os pedidos de mudança abertos e listar os que esperam sua revisão.",
      createdAt: ago(2),
    } as Approval);
  line("br5", by("otto"), "Approval request", 28, {
    meta: { approvalId: "ap-liga", bodyCode: "approval_request", bodyParams: { title: "Turn on: GitHub" } },
  });
  // A public link to a file, asked of Ana: only she decides it, so its card offers to have it asked of me.
  if (base)
    state.approvals.push({
      ...base,
      id: "ap-link",
      runId: "run-link",
      agentId: "otto",
      tool: "request_public_link",
      connector: null,
      scope: "drive:write",
      title: "Create a public link to a Drive file",
      detail: "",
      params: {
        file_id: "0c7d9f4e-1111-4a5b-9c3d-000000000001",
        minutes: 90,
        snapshot: { name: "rotas-de-santos.pdf", count: 1, digest: "d", replaces: false, minutes: 90 },
      },
      why: "O cliente pediu para baixar as rotas de dezembro.",
      canDecide: false,
      approvers: { label: "Ana", requestedByUserId: ana.id, requesterDecides: true, askerOnly: true },
      createdAt: ago(1),
    } as Approval);
  line("br6", by("otto"), "Approval request", 27, {
    meta: {
      approvalId: "ap-link",
      bodyCode: "approval_request",
      bodyParams: { title: "Create a public link to a Drive file" },
    },
  });
  const away = state.channels.find((c) => c.name === "vitrine");
  if (away) Object.assign(away, { isMember: false });
  return style ? withChatPrefs(state, { channelStyle: style, dmStyle: style }) : state;
}

async function broughtFiles(api: ApiClient) {
  const live = fakeLiveOf.get(api);
  const ids = await drawGallery(api, { pictures: { "capa-natal": views.lake ?? "" }, channelId: ENTREGAS });
  const made = async (kind: "document" | "spreadsheet" | "slides", title: string) => {
    const file = await live?.addFile(ORG_ID, { kind, title, channelId: ENTREGAS });
    return { id: file?.id ?? "", version: 1, title };
  };
  const artifacts = [
    await made("document", "Rotas de Santos em dezembro"),
    await made("spreadsheet", "Coletas da semana"),
    await made("slides", "Resumo para a equipe de entregas do litoral, com os prazos por bairro"),
  ];
  bringing?.messages.push(
    lineOf("br2", ENTREGAS, by("otto"), "Tudo sobre Santos, em um lugar só.", 38, {
      agentRunId: null,
      editedAt: null,
      meta: { artifacts },
    }),
  );
  bringing?.messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return ids;
}

/** Messages pinned before the app opened, whose list answers once the conversation has been on screen for a second. */
let pinnedFirst: string[] = [];
function pinnedBefore(s: FakeState) {
  const state = home(s);
  pinnedFirst = ["e2", "e5"];
  return state;
}

/** entregas ending in words that lead to another channel, first in their line. */
function linked(s: FakeState) {
  const state = home(s);
  state.messages.push(
    lineOf(
      "ln1",
      ENTREGAS,
      by("otto"),
      "#atendimento tem os prazos novos, bairro por bairro, e a lista de quem já foi avisado.",
      1,
      { agentRunId: null, editedAt: null },
    ),
  );
  return state;
}

/** estoque with only the question open, over the field. */
function asking(s: FakeState) {
  const state = docked(s);
  state.approvals = state.approvals.filter((a) => !a.id.startsWith("ap-g"));
  state.messages = state.messages.filter((m) => m.id !== "s2");
  return state;
}

/** entregas with a long past: farther up than the way back scrolls all along. */
function longPast(s: FakeState) {
  const state = home(s);
  const lines = [
    "Coleta da manhã feita, 18 volumes. Todos com etiqueta conferida e a nota dentro.",
    "Dois clientes de Blumenau pediram para receber à tarde. Já avisei a transportadora e ela confirmou.",
    "Perfeito. Me conta se algum voltar.",
    "Nenhum voltou. O de ontem, de Itajaí, foi entregue na segunda tentativa.",
  ];
  const who = [by("otto"), joao, me, by("otto")] as const;
  for (let n = 0; n < 72; n++)
    state.messages.push(
      lineOf(`past-${n}`, ENTREGAS, who[n % 4] ?? me, lines[n % 4] ?? "", 12 * DAY - n * 37, {
        agentRunId: null,
        editedAt: null,
      }),
    );
  state.messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return state;
}

const codeTask = (id: string, over: Partial<CodingTask>): CodingTask => ({
  id,
  threadId: id,
  provider: "t3",
  title: "Corrigir o total do carrinho",
  project: "atelie/loja",
  branch: "fix/carrinho",
  state: "working",
  text: null,
  url: "t3-thread://v2/env/mcp:launch:012abc",
  prUrl: null,
  prState: null,
  ci: null,
  canControl: true,
  tracksSteps: true,
  updatedAt: ago(0),
  ...over,
});

/** entregas with coding sessions as an agent starts them: one that goes on, one that asks, one to review, one a person
 * names, and an agent that doesn't answer me. */
function coding(s: FakeState) {
  const state = home(s);
  const say = (id: string, author: Message["author"], body: string, minutes: number, extra: Partial<Message> = {}) =>
    state.messages.push(lineOf(id, ENTREGAS, author, body, minutes, { agentRunId: null, editedAt: null, ...extra }));
  const session = (id: string) => ({ meta: { codingTask: { id, acknowledged: true } } });
  say("c1", by("tito"), "Pronto, com teste. Dá uma olhada quando puder.", 9, session("c1"));
  say("c2", me, "E o frete? #carrinho mexe nele também", 8, {
    meta: {
      codingRefs: {
        carrinho: { id: "c1", title: "Corrigir o total do carrinho", app: { id: "t3", name: "T3 Code", icon: null } },
      },
    },
  });
  say("c3", by("tito"), "Mexe. Tenho uma dúvida antes de seguir.", 7, session("c3"));
  say("c4", by("tito"), "Enquanto isso, comecei o recibo em PDF.", 5, session("c4"));
  say("c5", me, "@flor escreve o texto do recibo?", 2, { mentionedAgentIds: ["flor"] });
  const flor = state.agents.find((a) => a.id === "flor");
  if (flor) flor.canTalk = false;
  return state;
}
function codingApi(api: ApiClient) {
  homeApi(api);
  withSessions(api, [
    {
      task: codeTask("c1", {
        state: "completed",
        text: "O desconto sai junto com o cupom, e o frete volta a ser cobrado abaixo de R$ 200.",
        prUrl: "https://github.com/acme/loja/pull/318",
        prState: "open",
        ci: "passed",
        canMerge: true,
        changes: { files: 3, additions: 47, deletions: 5 },
        updatedAt: ago(9),
      }),
      steps: fixSteps("O desconto sai junto com o cupom."),
      files: FIXED_FILES,
    },
    {
      task: codeTask("c3", {
        title: "Frete abaixo de R$ 200",
        branch: "fix/frete",
        state: "waiting",
        waitingFor: "answer",
        text: "O frete volta também?\n• Sim, pelo valor cheio\n• Não, continua grátis",
        updatedAt: ago(6),
      }),
      steps: fixSteps("O frete volta também?"),
    },
    {
      task: codeTask("c4", { title: "Recibo em PDF", branch: "feat/recibo", updatedAt: ago(0) }),
      steps: fixSteps().slice(0, 8),
      files: FIXED_FILES.slice(0, 2),
    },
  ]);
  // geral's thread has two answers I didn't read.
  const inChannel = api.threads.inChannel.bind(api.threads);
  api.threads.inChannel = async (...args: Parameters<typeof inChannel>) => {
    const page = await inChannel(...args);
    return { ...page, threads: page.threads.map((x) => ({ ...x, unread: 2 })) };
  };
}

const crewed = (s: FakeState, jobs?: Parameters<typeof crew>[1]) => crew(home(s), jobs);
function crewServes(api: ApiClient) {
  homeApi(api);
  crewApi(api, () => mine);
}

export const REVIEW: Record<string, World> = {
  "review-coding": { signedIn: true, locale: "pt-BR", state: coding, prepare: codingApi },
  "review-long": { signedIn: true, locale: "pt-BR", state: longPast, prepare: homeApi },
  "review-pinned": { signedIn: true, locale: "pt-BR", state: pinnedBefore, prepare: homeApi },
  "review-merged": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => brought(s),
    prepare: homeApi,
    made: broughtFiles,
  },
  "review-merged-bubbles": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => brought(s, "bubbles"),
    prepare: homeApi,
    made: broughtFiles,
  },
  "review-merged-xl": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => withChatPrefs(brought(s), { textSize: "xl" }),
    prepare: homeApi,
    made: broughtFiles,
  },
  "review-merged-xs": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => withChatPrefs(brought(s), { textSize: "xs" }),
    prepare: homeApi,
    made: broughtFiles,
  },
  "review-live": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => {
      going = withChatPrefs(home(s), { dockRequests: true });
      return going;
    },
    prepare: homeApi,
    live: goesOn,
  },
  "review-sites": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => {
      reading = home(s);
      return reading;
    },
    prepare: homeApi,
    live: readsOn,
  },
  "review-sites-bubbles": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => {
      reading = withChatPrefs(home(s), { channelStyle: "bubbles", dmStyle: "bubbles" });
      return reading;
    },
    prepare: homeApi,
    live: readsOn,
  },
  "review-home": { signedIn: true, locale: "pt-BR", state: home, prepare: homeApi },
  /** The person chose where the app starts: a conversation, or wherever they were. */
  "review-start-chat": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => starts(home(s), { page: "channel", channelId: ENTREGAS }),
    prepare: homeApi,
  },
  "review-start-last": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => starts(home(s), { page: "last", channelId: null }),
    prepare: homeApi,
  },
  // The app never asks to notify on a Simulator (it registers only a real device): here the system's question comes.
  "review-push": {
    signedIn: true,
    locale: "pt-BR",
    state: home,
    prepare: (api) => {
      homeApi(api);
      void Notifications.requestPermissionsAsync();
    },
  },
  "review-net": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => {
      calling = home(s);
      return calling;
    },
    prepare: homeApi,
    live: news,
    net: 700,
  },
  "review-net-slow": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => {
      calling = home(s);
      return calling;
    },
    prepare: homeApi,
    live: news,
    net: 1700,
  },
  /** A server very far away, with nothing kept on the phone: its first answer takes longer than anyone expects. */
  "review-far": { signedIn: true, locale: "pt-BR", state: home, prepare: homeApi, net: 3800 },
  /** The server doesn't answer as the app opens, with nothing kept on the phone; then it does. */
  "review-down": {
    signedIn: true,
    locale: "pt-BR",
    state: home,
    prepare: homeApi,
    net: 300,
    silent: (_call, ms) => ms < 9000,
  },
  /** The same for longer: a try by hand, an address being typed and a try of its own all meet no answer. */
  "review-out": {
    signedIn: true,
    locale: "pt-BR",
    state: home,
    prepare: homeApi,
    net: 300,
    silent: (_call, ms) => ms < 30000,
  },
  /** Who I am comes and nothing else does, for half a minute: the home has nothing to show. */
  "review-mute": {
    signedIn: true,
    locale: "pt-BR",
    state: home,
    prepare: homeApi,
    net: 300,
    silent: (call, ms) => call !== "account.me" && ms < 32000,
  },
  /** All there, then no answer to anything from the 14th second to the 60th: a pull brings nothing. */
  "review-mute-pull": {
    signedIn: true,
    locale: "pt-BR",
    state: home,
    prepare: homeApi,
    net: 300,
    silent: (_call, ms) => ms > 14000 && ms < 60000,
  },
  /** The phone has no network at all: what it shows is what it kept. */
  "review-gone": { signedIn: true, locale: "pt-BR", state: home, prepare: homeApi, net: 300, silent: () => true },
  /** A conversation's messages don't come, for the first 45 seconds. */
  "review-mute-chat": {
    signedIn: true,
    locale: "pt-BR",
    state: home,
    prepare: homeApi,
    net: 300,
    silent: (call, ms) => /^chat\.(messages|thread)/.test(call) && ms < 45000,
  },
  "review-hold": { signedIn: true, locale: "pt-BR", state: (s) => holds(s), prepare: homeApi },
  "review-hold-long": { signedIn: true, locale: "pt-BR", state: (s) => holds(s, 6), prepare: homeApi },
  "review-hold-busy": { signedIn: true, locale: "pt-BR", state: (s) => holds(s), prepare: homeApi, live: handsFull },
  "review-away": { signedIn: true, locale: "pt-BR", state: (s) => wentOn(s), prepare: homeApi },
  "review-new": { signedIn: true, locale: "pt-BR", state: (s) => wentOn(s, 8), prepare: homeApi },
  "review-home-en": { signedIn: true, state: home, prepare: homeApi },
  "review-inbox": { signedIn: true, locale: "pt-BR", state: (s) => inboxDay(s), prepare: homeApi },
  "review-inbox-cards": { signedIn: true, locale: "pt-BR", state: (s) => offeredDay(s), prepare: homeApi },
  "review-inbox-done": { signedIn: true, locale: "pt-BR", state: (s) => inboxDay(s, false), prepare: homeApi },
  /** Agentes: four at work in four ways and a routine, two that ask, departments, two put away. */
  "review-agents": { signedIn: true, locale: "pt-BR", state: (s) => crewed(s), prepare: crewServes },
  /** The same team with nobody at work. */
  "review-agents-still": { signedIn: true, locale: "pt-BR", state: (s) => crewed(s, []), prepare: crewServes },
  /** The same team, its work going on by itself. */
  "review-agents-live": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => crewed(s),
    prepare: crewServes,
    live: (socket) => crewGoesOn(() => mine, socket),
  },
  /** The same team with all an agent's own page can hold. */
  "review-page": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => pageTeam(crewed(s)),
    prepare: crewServes,
    made: (api) => pageServes(api, () => mine),
  },
  /** The Drive: folders, a page being written now, a file of each type. */
  "review-drive": { signedIn: true, locale: "pt-BR", samples: false, state: home, prepare: homeApi, made: drive },
  /** Files opened and worked in: a guide with one of everything, a menu two others write in, a long one, one to read. */
  "review-files": { signedIn: true, locale: "pt-BR", samples: false, state: home, prepare: homeApi, made: files },
  "review-drive-empty": {
    signedIn: true,
    locale: "pt-BR",
    samples: false,
    state: home,
    prepare: homeApi,
    made: (api) => drive(api, { much: false }),
  },
  "review-dock": { signedIn: true, locale: "pt-BR", state: docked },
  "review-ask": { signedIn: true, locale: "pt-BR", state: asking },
  "review-links": { signedIn: true, locale: "pt-BR", state: linked, prepare: homeApi },
  "review-pt": { signedIn: true, locale: "pt-BR", state: team },
  "review-left": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => withChatPrefs(team(s), { channelStyle: "left", dmStyle: "left" }),
  },
  "review-bubbles": {
    signedIn: true,
    locale: "pt-BR",
    state: (s) => withChatPrefs(team(s), { channelStyle: "bubbles", dmStyle: "bubbles" }),
  },
};
