import type { ApiClient, Artifact, ArtifactAuthor, LiveKind } from "@agenteschat/client";
import { type PeerState, SYSTEM } from "@agenteschat/live";
import { type DocBlock, type DocRun, writeDocument } from "@agenteschat/live/document";
import {
  type AddSlideOptions,
  addElement,
  addSlide,
  deleteSlides,
  elementTextFragment,
  type NewElement,
  readSlide,
  setHidden,
  setTheme,
  slideIdsOf,
  type ThemeId,
} from "@agenteschat/live/slides";
import {
  addSheet,
  colIds,
  deleteRows,
  formatRange,
  insertRows,
  renameSheet,
  rowIds,
  setColWidth,
  setFrozen,
  setInput,
  setValues,
  sheetIds,
  sheetLocale,
} from "@agenteschat/live/spreadsheet";
import { Skia } from "@shopify/react-native-skia";
import { File, Paths } from "expo-file-system";
import { type Doc, XmlElement } from "yjs";
import { fakeLiveOf, NOW, ORG_ID } from "../../web/test/fake-api";
import { caretOf } from "../src/features/live-files/document/blocks";
import { wordsOf } from "../src/features/live-files/document/edits";
import { applyDiff, plainOf } from "../src/features/live-files/document/text";

/**
 * The files of the workshop of `review-home` opened and worked in: a guide with one of everything a page can hold, a
 * menu two others are writing in while I do, a long one, one I may only read. Everything made up.
 */

const GERAL = "00000000-0000-4000-8000-0000000000e6";
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const agent = (id: string): ArtifactAuthor => ({ type: "agent", id });
const person = (id: string): ArtifactAuthor => ({ type: "person", id });

const runs = (all: (string | DocRun)[]): DocRun[] => all.map((r) => (typeof r === "string" ? { text: r } : r));
const p = (id: string, ...all: (string | DocRun)[]): DocBlock => ({ type: "paragraph", id, runs: runs(all) });
const h = (level: 1 | 2 | 3, id: string, text: string): DocBlock => ({ type: "heading", id, level, runs: [{ text }] });
const item = (list: "bullet" | "ordered", id: string, level: number, ...all: (string | DocRun)[]): DocBlock => ({
  type: "paragraph",
  id,
  list,
  ...(level ? { level } : {}),
  runs: runs(all),
});
const cell = (text: string) => ({ blocks: [{ type: "paragraph" as const, runs: [{ text }] }] });

const GUIDE = (picture: string): DocBlock[] => [
  p("b-abre", "Tudo o que muda na oficina em dezembro, ", { text: "do papel ao frete", bold: true }, ". Quem tiver dúvida fala com a Bia."),
  h(1, "b-embrulho", "Embrulho"),
  p(
    "b-folha",
    "A folha nova tem ",
    { text: "70 por 100 cm", highlight: "#ffe99a" },
    " e cobre duas caixas médias. Veja ",
    { text: "como dobrar", link: "https://example.com/dobra" },
    " antes de cortar.",
  ),
  item("bullet", "b-i1", 0, "Fita vermelha nas caixas de Natal"),
  item("bullet", "b-i2", 1, "Laço duplo só nas grandes"),
  item("bullet", "b-i3", 0, "Papel de seda por dentro, ", { text: "sempre branco", italic: true }),
  h(2, "b-ordem", "A ordem do dia"),
  item("ordered", "b-o1", 0, "Separar os pedidos por região"),
  item("ordered", "b-o2", 0, "Conferir cada caixa com a lista, item por item, antes de fechar a fita"),
  item("ordered", "b-o3", 0, "Colar a etiqueta"),
  { type: "blockquote", id: "b-frase", blocks: [{ type: "paragraph", runs: [{ text: "Um embrulho bonito é aberto devagar." }] }] },
  { type: "image", id: "b-foto", asset: picture, alt: "A vitrine de Natal pronta" },
  h(2, "b-frete", "Frete por região"),
  {
    type: "table",
    id: "b-tabela",
    header: true,
    rows: [
      [cell("Região"), cell("Prazo"), cell("Preço")],
      [cell("Centro"), cell("1 dia"), cell("R$ 12")],
      [cell("Santos"), cell("2 dias"), cell("R$ 24")],
      [cell("Serra"), cell("3 dias"), cell("R$ 31")],
    ],
  },
  h(3, "b-codigo-t", "Cupom do site"),
  { type: "code_block", id: "b-codigo", language: "txt", text: "NATAL26\n10% até 20/12, uma vez por cliente" },
  { type: "horizontal_rule", id: "b-linha" },
  p("b-fim", "Atualizado pela Flor toda sexta."),
];

/** The paragraph everyone writes in, and the one Ana goes on with below it. */
const SHARED = "b-panetone";
const ANAS = "b-rabanada";
const MENU: DocBlock[] = [
  h(1, "b-cafe", "Nosso café da manhã de Natal"),
  p(SHARED, "Panetone da casa com fruta seca, manteiga batida e café coado na hora."),
  p(ANAS, "Rabanada assada, calda de laranja e canela."),
  h(2, "b-levar", "Para levar"),
  p("b-biscoito", "Caixa com seis biscoitos de gengibre, fita vermelha."),
];

const TOPICS = ["Papel", "Fita", "Caixas", "Etiquetas", "Frete", "Vitrine", "Site", "Feira", "Clientes", "Estoque"];
const LONG: DocBlock[] = TOPICS.flatMap((topic, t) => [
  h(2, `l-${t}`, topic),
  p(
    `l-${t}-a`,
    `O combinado de ${topic.toLowerCase()} vale para a loja e para o site. Quem mudar alguma coisa escreve aqui no mesmo dia, com o motivo, para ninguém descobrir pelo cliente.`,
  ),
  ...[0, 1, 2, 3].map((n) => item("bullet", `l-${t}-${n}`, 0, `Ponto ${n + 1} de ${topic.toLowerCase()}, revisto pela Bia`)),
  p(
    `l-${t}-b`,
    "Dúvidas vão para a conversa do arquivo. A Flor responde no mesmo dia e, se for o caso, muda o texto aqui em cima.",
  ),
]);

type Slide = AddSlideOptions & { also?: NewElement; hidden?: boolean };
/** The kits' presentation: a slide of each kind a real one has, one of them kept out of what is presented. */
const KITS = (picture: string): Slide[] => [
  {
    layout: "title",
    title: "Kits 2027",
    body: "12 caixas, uma por mês",
    notes: "Começar com a caixa de janeiro já aberta na mesa. Quem quiser pode tocar no papel.",
  },
  {
    layout: "image-left",
    title: "A caixa de janeiro",
    body: "- Papel kraft e fita de algodão\n- Cartão escrito à mão\n- Entrega até o dia 5",
    image: { asset: picture },
    notes: "Mostrar o cartão.",
  },
  { layout: "big-number", title: "428", body: "pedidos em dezembro, 96 a mais que no ano passado" },
  {
    layout: "title-only",
    title: "De onde vêm os pedidos",
    also: {
      type: "chart",
      box: { x: 120, y: 304, w: 1680, h: 680 },
      chart: {
        type: "bar",
        title: "",
        labels: ["Centro", "Lagoa", "Santos", "Serra", "Vila Nova"],
        series: [{ name: "Pedidos", values: [128, 96, 54, 41, 39] }],
      },
    },
  },
  {
    layout: "title-only",
    title: "O que vai em cada caixa",
    also: {
      type: "table",
      box: { x: 120, y: 304, w: 1680, h: 560 },
      table: {
        header: true,
        rows: [
          ["Caixa", "Papel", "Fita", "Preço"],
          ["Pequena", "Kraft", "Algodão", "R$ 48"],
          ["Média", "Seda", "Cetim", "R$ 72"],
          ["Grande", "Seda dupla", "Cetim larga", "R$ 110"],
        ],
      },
    },
  },
  { layout: "quote", title: "Um embrulho bonito é aberto devagar.", body: "Bia, na feira de 2025", hidden: true },
];
/** Written by Flor while I am in it, and gone through by Ana, who presents it. */
const FAIR: Slide[] = [
  { layout: "title", title: "Feira de janeiro", body: "Praça da Matriz, dia 16" },
  { layout: "title-body", title: "Quem fica onde", body: "Barraca 1: Bia e João" },
  { layout: "title-body", title: "O que levar", body: "Caixas prontas, papel e fita" },
  { layout: "title-only", title: "Volta às 18h" },
];
const deck =
  (theme: ThemeId, slides: Slide[]) =>
  (y: Doc): void => {
    deleteSlides(y, slideIdsOf(y), SYSTEM);
    setTheme(y, theme, SYSTEM);
    for (const { also, hidden, ...slide } of slides) {
      const made = addSlide(y, slide, SYSTEM);
      if (also) addElement(y, made, also, SYSTEM);
      if (hidden) setHidden(y, made, true, SYSTEM);
    }
  };

const PT = sheetLocale("pt-BR");

/** A sheet as one would type it: its first row in bold, and its last too where it sums the others. */
interface Table {
  name: string;
  rows: string[][];
  widths?: number[];
  sums?: boolean;
  frozen?: boolean;
  /** Given on the web, by row and column: fill, words' color, how a number is written. */
  colors?: { r1: number; c1: number; r2: number; c2: number; bg?: string; fc?: string; nf?: string }[];
}
const HEAD = ["Região", "Pedidos", "Total", "Meta", "Ticket"];
const TICKET = ["73,59", "74,79", "79,81", "79,51", "79,62", "82,12", "79,46"];
const SOLD = [
  ["Centro", "128", "9.420", "9.000"],
  ["Lagoa", "96", "7.180", "7.500"],
  ["Santos", "54", "4.310", "4.000"],
  ["Serra", "41", "3.260", "3.500"],
  ["Vila Nova", "39", "3.105", "2.800"],
  ["Porto", "33", "2.710", "3.000"],
  ["Outras", "37", "2.940", "2.500"],
].map((row, i) => [...row, TICKET[i] ?? ""]);
const DAYS = Array.from({ length: 30 }, (_, i) => {
  const orders = 8 + ((i * 7) % 11);
  const cards = Math.round(orders * 0.6);
  return [
    `${String(i + 1).padStart(2, "0")}/11/2026`,
    String(orders),
    String(cards),
    String(orders - cards),
    `=B${i + 2}*74,5`,
    ["Loja", "Site", "Feira"][i % 3] ?? "",
    i % 9 === 4 ? "Faltou papel de seda no fim da tarde" : "",
  ];
});
/** The month's sales by place, last month's by day, and a small one with colors of its own. */
const SALES: Table[] = [
  {
    name: "Dezembro",
    rows: [HEAD, ...SOLD, ["Total", "=SOMA(B2:B8)", "=SOMA(C2:C8)", "=SOMA(D2:D8)", "=C9/B9"]],
    widths: [118, 92, 98, 98, 92],
    sums: true,
    colors: [{ r1: 8, c1: 4, r2: 8, c2: 4, nf: "#,##0.00" }],
  },
  {
    name: "Novembro",
    rows: [["Dia", "Pedidos", "Cartão", "Pix", "Total", "Onde", "Nota"], ...DAYS],
    widths: [112, 88, 80, 72, 104, 80, 220],
    frozen: true,
    colors: [{ r1: 1, c1: 4, r2: 30, c2: 4, nf: "#,##0.00" }],
  },
  {
    name: "Por região",
    rows: [
      ["Região", "Situação", "Quem cuida"],
      ["Centro", "Acima da meta", "Ana"],
      ["Lagoa", "Perto da meta", "João"],
      ["Santos", "Acima da meta", "Ana"],
      ["Serra", "Abaixo da meta", "Bia"],
      ["Vila Nova", "Acima da meta", "Bia"],
      ["Porto", "Abaixo da meta", "João"],
    ],
    widths: [118, 148, 128],
    colors: [
      { r1: 0, c1: 0, r2: 0, c2: 2, bg: "#1f3a5f", fc: "#ffffff" },
      { r1: 1, c1: 1, r2: 1, c2: 1, bg: "#d8f3dc", fc: "#000000" },
      { r1: 2, c1: 1, r2: 2, c2: 1, bg: "#fff3bf" },
      { r1: 3, c1: 1, r2: 3, c2: 1, bg: "#d8f3dc", fc: "#000000" },
      { r1: 4, c1: 1, r2: 4, c2: 1, fc: "#c0291f" },
      { r1: 5, c1: 1, r2: 5, c2: 1, bg: "#d8f3dc", fc: "#000000" },
      { r1: 6, c1: 1, r2: 6, c2: 1, fc: "#c0291f" },
    ],
  },
];
/** What the workshop has in store, which Nilo goes on counting while I write in it. */
const STOCK: Table[] = [
  {
    name: "Papel e fita",
    rows: [
      ["Item", "Tem", "Mínimo", "Falta"],
      ["Papel kraft", "42", "30", "=MÁXIMO(0;C2-B2)"],
      ["Papel de seda", "18", "25", "=MÁXIMO(0;C3-B3)"],
      ["Fita verde", "", "20", ""],
      ["Fita vermelha", "", "20", ""],
      ["Caixa pequena", "", "40", ""],
      ["Caixa grande", "", "15", ""],
      ["Etiqueta", "", "200", ""],
      ["Barbante", "9", "12", "=MÁXIMO(0;C9-B9)"],
      ["Cera", "6", "4", "=MÁXIMO(0;C10-B10)"],
    ],
    widths: [138, 84, 92, 84],
  },
];
/** Which I may only read. */
const PRICES: Table[] = [
  {
    name: "Sheet",
    rows: [
      ["Kit", "Loja", "Revenda", "O que leva"],
      ["Pequeno", "R$ 48,00", "R$ 36,00", "Papel, fita e um cartão"],
      ["Médio", "R$ 86,00", "R$ 64,00", "Papel, duas fitas, um cartão e uma vela de cera de abelha"],
      ["Grande", "R$ 132,00", "R$ 98,00", "A caixa inteira, com o laço feito à mão no dia da entrega"],
    ],
    widths: [96, 104, 104, 260],
  },
];
const workbook =
  (tables: Table[]) =>
  (y: Doc): void => {
    for (const [at, { name, rows, widths = [], sums, frozen, colors = [] }] of tables.entries()) {
      const [first = ""] = sheetIds(y);
      const sheet = at === 0 ? first : addSheet(y, name, SYSTEM);
      if (at === 0) renameSheet(y, sheet, name, SYSTEM);
      setValues(y, { sheet, row: 0, col: 0 }, rows, PT, SYSTEM);
      const c2 = (rows[0]?.length ?? 1) - 1;
      for (const row of sums ? [0, rows.length - 1] : [0])
        formatRange(y, { sheet, r1: row, c1: 0, r2: row, c2 }, { b: 1 }, SYSTEM);
      for (const { bg, fc, nf, ...box } of colors)
        formatRange(
          y,
          { sheet, ...box },
          { ...(bg ? { bg } : {}), ...(fc ? { fc } : {}), ...(nf ? { nf } : {}) },
          SYSTEM,
        );
      for (const [col, px] of widths.entries()) setColWidth(y, sheet, col, px, SYSTEM);
      if (frozen) setFrozen(y, sheet, 1, 0, SYSTEM);
    }
  };

/** A shelf at night with a wrapped box, drawn for this world. */
const SHELF = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="720" viewBox="0 0 200 120"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1f3a5f"/><stop offset="1" stop-color="#335c86"/></linearGradient></defs><rect width="200" height="120" fill="url(#g)"/><g fill="#ffe7a8"><circle cx="22" cy="17" r="2.6"/><circle cx="52" cy="24" r="2.6"/><circle cx="84" cy="27" r="2.6"/><circle cx="116" cy="27" r="2.6"/><circle cx="148" cy="23" r="2.6"/><circle cx="178" cy="15" r="2.6"/></g><rect y="94" width="200" height="26" fill="#7a4b2e"/><rect y="94" width="200" height="3.5" fill="#9b6540"/><rect x="67" y="48" width="66" height="48" rx="3" fill="#f0dcb6"/><rect x="63" y="40" width="74" height="13" rx="3" fill="#f3dfba"/><rect x="94" y="40" width="12" height="56" fill="#c4364a"/><rect x="24" y="68" width="24" height="28" rx="2.5" fill="#5f9f86"/><rect x="153" y="60" width="22" height="36" rx="2.5" fill="#e58a5a"/></svg>`;

/** An SVG of ours as a PNG on this phone: its address and its size. */
async function drawn(key: string, svg: string) {
  const picture = Skia.SVG.MakeFromString(svg);
  const surface = picture && Skia.Surface.MakeOffscreen(picture.width(), picture.height());
  if (!picture || !surface) throw new Error(`Could not draw ${key}`);
  surface.getCanvas().drawSvg(picture);
  const file = new File(Paths.cache, `${key}.png`);
  await file.write(surface.makeImageSnapshot().encodeToBytes());
  return { uri: file.uri, width: picture.width(), height: picture.height() };
}

export async function files(api: ApiClient) {
  const live = fakeLiveOf.get(api);
  if (!live) return {};
  const said = new Map<string, Partial<Artifact>>();
  const { get, list, page, conversation } = api.artifacts;
  const told = <T extends Artifact>(a: T): T => ({ ...a, ...said.get(a.id) });
  api.artifacts.get = async (orgId, id, version) => told(await get(orgId, id, version));
  api.artifacts.list = async (orgId, filters = {}) => (await list(orgId, filters)).map(told);
  api.artifacts.page = async (orgId, filters = {}, cursor) => {
    const got = await page(orgId, filters, cursor);
    return { ...got, artifacts: got.artifacts.map(told) };
  };
  // As the server does: once a file has a conversation, its reads say so.
  api.artifacts.conversation = async (orgId, id) => {
    const made = await conversation(orgId, id);
    const talk = { ...made, count: 0, lastAt: null, participants: [], working: false };
    said.set(id, { ...said.get(id), conversation: talk });
    return made;
  };
  // A file's own pictures are drawn on the phone: their addresses are there.
  const local = new Map<string, string>();
  const { assetUrl } = api.live;
  api.live.assetUrl = (orgId, fileId, assetId) => local.get(assetId) ?? assetUrl(orgId, fileId, assetId);

  const ids: Record<string, string> = {};
  const add = async (key: string, kind: LiveKind, title: string, init: (doc: Doc) => void, over: Partial<Artifact>) => {
    const { id } = await live.addFile(ORG_ID, { kind, title, init, folderId: null });
    ids[key] = id;
    said.set(id, over);
    return id;
  };
  const by = (who: ArtifactAuthor, minutes: number): Partial<Artifact> => ({
    createdBy: who,
    updatedBy: who,
    createdAt: ago(minutes + 300),
    updatedAt: ago(minutes),
  });
  const doc = (blocks: DocBlock[]) => (y: Doc) => void writeDocument(y, blocks, SYSTEM);

  const shelf = await drawn("a-vitrine", SHELF);
  local.set("a-vitrine", shelf.uri);
  live.assets.set("a-vitrine", {
    id: "a-vitrine",
    fileId: "",
    contentType: "image/png",
    size: 1,
    width: shelf.width,
    height: shelf.height,
  });
  await add("a-guia", "document", "Guia da oficina", doc(GUIDE("a-vitrine")), by(agent("flor"), 42));
  const menu = await add("a-juntos", "document", "Cardápio de dezembro", doc(MENU), by(agent("flor"), 1));
  await add("a-longo", "document", "Combinados do ateliê", doc(LONG), by(agent("flor"), 60 * 26));
  const read = await add(
    "a-lendo",
    "document",
    "Regras da feira de setembro, com horários e quem fica em cada barraca",
    doc(GUIDE("a-vitrine").slice(0, 9)),
    { ...by(person("u-bia"), 60 * 30), myAccess: "view" } as Partial<Artifact>,
  );
  live.server.setMode(read, "view");
  const kits = await add("a-kits", "slides", "Kits 2027", deck("paper", KITS("a-vitrine")), by(agent("mel"), 18));
  const [, january] = slideIdsOf(live.server.file(kits).doc);
  live.server.setPeer(kits, 101, { user: { kind: "agent", id: "mel" }, mode: "viewing", at: { slide: january ?? "" } });
  const fair = await add("a-feira", "slides", "Feira de janeiro", deck("night", FAIR), by(agent("flor"), 1));
  const proposal = await add(
    "a-proposta",
    "slides",
    "Proposta de embalagens para o Café Aurora e as lojas do centro",
    deck("forest", KITS("a-vitrine").slice(0, 3)),
    { ...by(person("u-bia"), 60 * 50), myAccess: "view" } as Partial<Artifact>,
  );
  live.server.setMode(proposal, "view");
  await add("a-vazia", "slides", "Reunião de segunda", deck("sky", []), by(person("u-bia"), 60 * 3));
  const sales = await add("a-vendas", "spreadsheet", "Vendas de dezembro", workbook(SALES), by(agent("nilo"), 24));
  live.server.setPeer(sales, 101, {
    user: { kind: "person", id: "u-ana" },
    mode: "viewing",
    ...onCells(live.server.file(sales).doc, { r1: 3, c1: 1, r2: 3, c2: 1 }),
  });
  const stock = await add("a-estoque", "spreadsheet", "Estoque do ateliê", workbook(STOCK), by(agent("nilo"), 1));
  const prices = await add(
    "a-precos",
    "spreadsheet",
    "Tabela de preços para as lojas e as revendas, com o que vai em cada kit",
    workbook(PRICES),
    { ...by(person("u-bia"), 60 * 70), myAccess: "view" } as Partial<Artifact>,
  );
  live.server.setMode(prices, "view");
  // Said in "geral", as I do after making one.
  await api.chat.post(ORG_ID, GERAL, { body: "O guia da oficina de dezembro", attachments: [ids["a-guia"] ?? ""] });
  await api.chat.post(ORG_ID, GERAL, { body: "E as vendas do mês", attachments: [sales] });
  writing(live, menu);
  presenting(live, fair);
  counting(live, stock);
  return ids;
}

/** Where someone is on a file's first sheet, as their app would say it. */
function onCells(doc: Doc, { r1, c1, r2, c2 }: { r1: number; c1: number; r2: number; c2: number }, editing = false) {
  const [sheet = ""] = sheetIds(doc);
  const rows = rowIds(doc, sheet);
  const cols = colIds(doc, sheet);
  const sel = { sheet, r1: rows[r1] ?? "", c1: cols[c1] ?? "", r2: rows[r2] ?? "", c2: cols[c2] ?? "" };
  return { at: { sheet }, sel: { sheet: editing ? { ...sel, editing } : sel } };
}

/**
 * Nilo counting the workshop's things while I write in the same sheet: a number a turn, what is missing beside it, then
 * a row put in on top of them all, and all of it taken out to begin again.
 */
function counting(live: Live, id: string) {
  const { server } = live;
  const [sheet = ""] = sheetIds(server.file(id).doc);
  const counted = ["14", "22", "35", "15", "180"];
  let turn = 0;
  let over = false;
  const write = (row: number, col: number, text: string) => {
    server.edit(id, (doc) => void setInput(doc, { sheet, row, col }, text, PT, SYSTEM));
    server.setPeer(id, 101, {
      user: { kind: "agent", id: "nilo" },
      mode: "editing",
      ...onCells(server.file(id).doc, { r1: row, c1: col, r2: row, c2: col }, true),
      activity: { key: "writingCells", params: { range: `${"ABCD"[col]}${row + 1}` } },
    });
  };
  const step = () => {
    const at = turn % (counted.length * 2 + 4);
    const row = 3 + Math.floor(at / 2);
    if (at < counted.length * 2) {
      if (at % 2 === 0) write(row, 1, counted[at / 2] ?? "");
      else write(row, 3, `=MÁXIMO(0;C${row + 1}-B${row + 1})`);
    } else if (at === counted.length * 2) {
      server.edit(id, (doc) => insertRows(doc, sheet, 1, 1, SYSTEM));
      over = true;
      write(1, 0, "Contado hoje");
    } else if (at === counted.length * 2 + 3) {
      server.edit(id, (doc) => {
        if (over) deleteRows(doc, sheet, 1, 1, SYSTEM);
        for (let i = 0; i < counted.length; i++)
          for (const col of [1, 3]) setInput(doc, { sheet, row: 3 + i, col }, "", PT, SYSTEM);
      });
      over = false;
    }
    turn++;
  };
  step();
  setInterval(step, 1300);
}

type Live = NonNullable<ReturnType<typeof fakeLiveOf.get>>;

/**
 * Flor and Ana at work while I write. Flor adds words before mine and after them in the same paragraph, one at a time,
 * then takes them out and begins again. Ana goes on with the paragraph under it, her caret where she is.
 */
function writing(live: Live, id: string) {
  const { server } = live;
  const before = ["Todo ", "sábado, ", "das ", "oito ", "às ", "onze: "];
  const after = [" Servido", " com", " chá", " de", " hibisco."];
  const flor: PeerState = {
    user: { kind: "agent", id: "flor" },
    mode: "editing",
    sel: { document: [SHARED] },
    activity: { key: "writingDocument" },
  };
  const theirs = [" Leva", " leite", " de", " coco", " e", " um", " toque", " de", " cravo."];
  const change = (block: string, at: (words: string) => number, insert: string, remove = 0) =>
    server.edit(id, (doc) => {
      const words = wordsOf(doc, block);
      if (words) applyDiff(words, { at: at(plainOf(words)), insert, remove }, {});
    });
  const end = (words: string) => words.length;
  const all = (words: readonly string[]) => words.join("").length;
  let turn = 0;
  const step = () => {
    const at = turn % (before.length + after.length + 2);
    const mine = before[at];
    const later = after[at - before.length];
    if (mine) change(SHARED, () => all(before.slice(0, at)), mine);
    else if (later) change(SHARED, end, later);
    else if (at === before.length + after.length + 1) {
      change(SHARED, (words) => words.length - all(after), "", all(after));
      change(SHARED, () => 0, "", all(before));
    }
    server.setPeer(id, 101, flor);
    const word = theirs[turn % (theirs.length + 1)];
    if (word) change(ANAS, end, word);
    else change(ANAS, (words) => words.length - all(theirs), "", turn ? all(theirs) : 0);
    server.edit(id, (doc) => {
      const words = wordsOf(doc, ANAS);
      if (!words) return;
      const { length } = plainOf(words);
      const cursorPm = caretOf(words, { start: length, end: length });
      server.setPeer(id, 202, { user: { kind: "person", id: "u-ana" }, mode: "editing", cursorPm });
    });
    turn++;
  };
  step();
  setInterval(step, 1300);
}

/**
 * The fair's presentation while I am in it. Flor goes on with the words of its second slide, before mine and after them,
 * one word at a time, then takes hers out and begins again. Ana presents it, a slide every four seconds.
 */
function presenting(live: Live, id: string) {
  const { server } = live;
  const slides = slideIdsOf(server.file(id).doc);
  const [, second = ""] = slides;
  const box = readSlide(server.file(id).doc, second)?.elements.find(({ role }) => role === "body")?.id ?? "";
  const before = ["Das ", "9h ", "às ", "13h: "];
  const after = [" Barraca", " 2:", " Ana", " e", " Tito."];
  const all = (words: readonly string[]) => words.join("").length;
  const change = (at: (words: string) => number, insert: string, remove = 0) =>
    server.edit(id, (doc) => {
      const words = elementTextFragment(doc, second, box)?.get(0);
      if (words instanceof XmlElement) applyDiff(words, { at: at(plainOf(words)), insert, remove }, {});
    });
  const end = (words: string) => words.length;
  const since = NOW.getTime();
  let turn = 0;
  const step = () => {
    const at = turn % (before.length + after.length + 2);
    const mine = before[at];
    const later = after[at - before.length];
    if (mine) change(() => all(before.slice(0, at)), mine);
    else if (later) change(end, later);
    else if (at === before.length + after.length + 1) {
      change((words) => words.length - all(after), "", all(after));
      change(() => 0, "", all(before));
    }
    const slide = slides[Math.floor(turn / 3) % slides.length] ?? "";
    server.setPeer(id, 101, {
      user: { kind: "agent", id: "flor" },
      mode: "editing",
      at: { slide: second },
      sel: { slide: [box] },
    });
    server.setPeer(id, 202, {
      user: { kind: "person", id: "u-ana" },
      mode: "viewing",
      at: { slide },
      presenting: { slide, since },
    });
    turn++;
  };
  step();
  setInterval(step, 1300);
}
