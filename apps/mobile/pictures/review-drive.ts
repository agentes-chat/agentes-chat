import type { ApiClient, Artifact, ArtifactAuthor, ArtifactFilters, LiveKind, LivePresent } from "@agenteschat/client";
import { sortArtifacts } from "@agenteschat/client/lib/drive";
import {
  addShape,
  markdownToBlocks,
  type NoteColor,
  renameSheet,
  SYSTEM,
  setValues,
  sheetIds,
  sheetLocale,
  slidesFromData,
  writeDocument,
} from "@agenteschat/live";
import { Skia } from "@shopify/react-native-skia";
import { File, Paths } from "expo-file-system";
import type * as Y from "yjs";
import { fakeLiveOf, NOW, ORG_ID } from "../../web/test/fake-api";
import { rememberLocalCopy } from "../src/features/files/source";
import { uploadPart } from "../src/features/files/upload-part";

/**
 * The Drive of the workshop of `review-home`: what its people and agents keep there, in folders and out of them, one
 * being written now. Everything made up.
 */

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const HOUR = 60;
const DAY = 24 * HOUR;
const agent = (id: string): ArtifactAuthor => ({ type: "agent", id });
const person = (id: string): ArtifactAuthor => ({ type: "person", id });
const [me, ana, joao, bia, caio] = [
  person("u-walter"),
  person("u-ana"),
  person("u-joao"),
  person("u-bia"),
  person("u-caio"),
];

const MENU = `# Cardápio de dezembro

## Nosso café da manhã de Natal

Panetone da casa com fruta seca, manteiga batida e café coado na hora.

Rabanada assada, calda de laranja e canela.

## Para levar

Caixa com seis biscoitos de gengibre, fita vermelha.`;
const CONTRACT = `1. O fornecedor entrega 400 folhas por mês, sempre na primeira semana.
2. O preço fica o mesmo até junho.
3. Folha com defeito volta sem custo para o ateliê.
4. O pagamento sai no dia 10.`;
const MINUTES = `Presentes: Bia, João e Otto.

- A vitrine de Natal fica pronta na sexta
- João confirma o frete de Santos
- Otto fecha a compra do papel

Próxima conversa na quinta, 10:00.`;
const POSTS = `Três ideias por semana, sempre com foto nossa.

- [x] Bastidores do embrulho
- [ ] A fita que mais saiu
- [ ] Um pedido que emocionou`;

const doc = (markdown: string) => (y: Y.Doc) => void writeDocument(y, markdownToBlocks(markdown), SYSTEM);
const sheet = (name: string, rows: string[][]) => (y: Y.Doc) => {
  const first = sheetIds(y)[0] as string;
  renameSheet(y, first, name, SYSTEM);
  setValues(y, { sheet: first, row: 0, col: 0 }, rows, sheetLocale("pt-BR"), SYSTEM);
};
const words = (text: string) => [{ runs: [{ text }] }];
const deck = (theme: "night" | "sky" | "forest", title: string, subtitle: string) => (y: Y.Doc) =>
  slidesFromData(
    y,
    {
      w: 1920,
      h: 1080,
      theme,
      media: {},
      slides: [
        {
          layout: "title",
          elements: [
            { type: "shape", x: 1430, y: 130, w: 260, h: 260, style: { shape: "ellipse", fill: "#ffbf57" } },
            { type: "shape", x: 880, y: 660, w: 1300, h: 1300, style: { shape: "ellipse", fill: "#3b58b8" } },
            { type: "shape", x: 120, y: 800, w: 1100, h: 1100, style: { shape: "ellipse", fill: "#2a4290" } },
            { type: "text", role: "title", x: 140, y: 250, w: 1300, h: 220, text: words(title), style: { size: 180 } },
            {
              type: "text",
              role: "subtitle",
              x: 140,
              y: 480,
              w: 1300,
              h: 110,
              text: words(subtitle),
              style: { size: 76 },
            },
          ],
        },
      ],
    },
    SYSTEM,
  );
const board = (notes: [string, NoteColor, number, number][]) => (y: Y.Doc) => {
  for (const [text, color, x, at] of notes)
    addShape(y, { type: "note", x, y: at, w: 220, h: 160, text, color }, SYSTEM);
};

/** A wrapped box on a shelf and rolls of ribbon, drawn for this world. */
const PICTURES = {
  gift: `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="720" viewBox="0 0 160 120"><defs><linearGradient id="gg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1f3a5f"/><stop offset="1" stop-color="#335c86"/></linearGradient><linearGradient id="gb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f7ead2"/><stop offset="1" stop-color="#e9d2a8"/></linearGradient></defs><rect width="160" height="120" fill="url(#gg)"/><g fill="#ffe7a8"><circle cx="18" cy="17" r="2.6"/><circle cx="42" cy="24" r="2.6"/><circle cx="66" cy="27" r="2.6"/><circle cx="92" cy="27" r="2.6"/><circle cx="117" cy="23" r="2.6"/><circle cx="142" cy="15" r="2.6"/></g><path d="M0 10Q80 40 160 8" fill="none" stroke="#0f2340" stroke-width="1.2"/><rect y="94" width="160" height="26" fill="#7a4b2e"/><rect y="94" width="160" height="3.5" fill="#9b6540"/><rect x="47" y="48" width="66" height="48" rx="3" fill="url(#gb)"/><rect x="43" y="40" width="74" height="13" rx="3" fill="#f3dfba"/><rect x="74" y="40" width="12" height="56" fill="#c4364a"/><rect x="74" y="40" width="12" height="13" fill="#a92a3d"/><path d="M80 41c-9-15-26-14-25-5 1 6 14 7 25 5Zm0 0c9-15 26-14 25-5-1 6-14 7-25 5Z" fill="#d9475c"/><circle cx="80" cy="40" r="4.5" fill="#a92a3d"/><rect x="14" y="68" width="24" height="28" rx="2.5" fill="#5f9f86"/><rect x="24" y="68" width="4.5" height="28" fill="#e9f3ee"/><rect x="123" y="60" width="22" height="36" rx="2.5" fill="#e58a5a"/><rect x="123" y="75" width="22" height="4.5" fill="#fff0e4"/></svg>`,
  ribbons: `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="960" viewBox="0 0 120 160"><rect width="120" height="160" fill="#efe6dc"/><circle cx="42" cy="46" r="26" fill="#c4364a"/><circle cx="42" cy="46" r="17" fill="#d9596b"/><circle cx="42" cy="46" r="8" fill="#efe6dc"/><circle cx="92" cy="70" r="23" fill="#2f6f8f"/><circle cx="92" cy="70" r="15" fill="#4a8fb0"/><circle cx="92" cy="70" r="7" fill="#efe6dc"/><circle cx="38" cy="112" r="24" fill="#d99a2b"/><circle cx="38" cy="112" r="16" fill="#edb84f"/><circle cx="38" cy="112" r="7.5" fill="#efe6dc"/><circle cx="90" cy="130" r="21" fill="#4b7f5c"/><circle cx="90" cy="130" r="14" fill="#68a07b"/><circle cx="90" cy="130" r="6.5" fill="#efe6dc"/></svg>`,
} as const;

/** The bundled drawing `svg` as a PNG on this phone, sent to the Drive as a person's own picture. */
async function picture(api: ApiClient, key: string, name: string, svg: string, folderId: string | null) {
  const drawn = Skia.SVG.MakeFromString(svg);
  const surface = drawn && Skia.Surface.MakeOffscreen(drawn.width(), drawn.height());
  if (!drawn || !surface) throw new Error(`Could not draw ${name}`);
  surface.getCanvas().drawSvg(drawn);
  const bytes = surface.makeImageSnapshot().encodeToBytes();
  const file = new File(Paths.cache, `${key}.png`);
  await file.write(bytes);
  const part = uploadPart({ uri: file.uri, name, type: "image/png" });
  Object.assign(part, { size: bytes.length });
  const saved = await api.artifacts.upload(ORG_ID, part, { folderId });
  rememberLocalCopy(ORG_ID, key, file.uri, saved.version);
  rememberLocalCopy(ORG_ID, key, file.uri);
  return saved.id;
}

/** A file sent as it is: its words when it has some, else only its name and its type. */
async function sent(api: ApiClient, name: string, type: string, folderId: string | null, text = "") {
  const file = new File(Paths.cache, `sent-${name}`);
  await file.write(text);
  const part = uploadPart({ uri: file.uri, name, type });
  Object.assign(part, { size: text.length || 48_213, text: async () => text });
  return (await api.artifacts.upload(ORG_ID, part, { folderId })).id;
}

const PROMO = `<!doctype html><html><head><title>Semana da fita</title><style>body{font-family:sans-serif}</style></head>
<body><h1>Semana da fita</h1><p>Toda fita com 20% até domingo.</p><h2>Como pedir</h2><ul><li>Escolha a cor</li><li>Diga quantos metros</li><li>Retire na loja ou receba em casa</li></ul></body></html>`;

const DIFF = `@@ -12,7 +12,9 @@ export function frete(pedido) {
   const base = tabela[pedido.regiao];
-  return base;
+  if (!base) return combinar(pedido);
+  const peso = pedido.itens.reduce((t, i) => t + i.peso, 0);
+  return base + peso * PRECO_QUILO;
 }`;

/** Who made a file last and when, over what the fake server says of it (it was all made now, by who is signed in). */
type Said = Pick<Artifact, "createdBy" | "updatedBy" | "createdAt" | "updatedAt"> & Partial<Artifact>;

export async function drive(api: ApiClient, { much = true } = {}) {
  const live = fakeLiveOf.get(api);
  if (!live) return {};
  const said = new Map<string, Said>();
  const ids: Record<string, string> = {};
  const folder = async (key: string, name: string, parentId: string | null = null) => {
    const made = await api.artifacts.createFolder(ORG_ID, { name, parentId });
    ids[key] = made.id;
    return made.id;
  };
  const keep = (key: string, id: string, who: ArtifactAuthor, minutes: number, over: Partial<Artifact> = {}) => {
    ids[key] = id;
    said.set(id, {
      createdBy: who,
      updatedBy: who,
      createdAt: ago(minutes + 3 * HOUR),
      updatedAt: ago(minutes),
      ...over,
    });
    return id;
  };
  const written = async (kind: LiveKind, title: string, init: (y: Y.Doc) => void, folderId: string | null = null) =>
    (await live.addFile(ORG_ID, { kind, title, init, folderId })).id;

  // Before any file is made: a screen reads the list again as each one lands.
  const { page, get, list } = api.artifacts;
  const told = <T extends Artifact>(a: T): T => ({ ...a, ...said.get(a.id) });
  const wants = (a: Artifact, f: ArtifactFilters) =>
    !f.who || a.createdBy.type === (f.who === "agents" ? "agent" : "person");
  api.artifacts.page = async (orgId, filters = {}, cursor) => {
    const { who: _, sort = "recent", limit, ...rest } = filters;
    const got = await page(orgId, rest, cursor);
    const all = sortArtifacts(got.artifacts.map(told), sort, "pt-BR").filter((a) => wants(a, filters));
    return { ...got, artifacts: limit ? all.slice(0, limit) : all };
  };
  api.artifacts.list = async (orgId, filters = {}) => (await list(orgId, filters)).map(told);
  api.artifacts.get = async (orgId, id, version) => told(await get(orgId, id, version));

  if (much) {
    const clients = await folder("d-clientes", "Clientes");
    const campaigns = await folder("d-campanhas", "Campanhas");
    await folder("d-financeiro", "Financeiro");
    const photos = await folder("d-fotos", "Fotos");
    await folder("d-natal", "Natal", campaigns);
    await folder("d-papelaria", "Fornecedores de papel e de embalagem", clients);

    const menu = keep("f-cardapio", await written("document", "Cardápio de dezembro", doc(MENU)), agent("flor"), 1);
    const sales = keep(
      "f-vendas",
      await written(
        "spreadsheet",
        "Vendas de outubro",
        sheet("Outubro", [
          ["Região", "Pedidos", "Total"],
          ["Centro", "128", "9420"],
          ["Lagoa", "96", "7180"],
          ["Santos", "54", "4310"],
          ["Serra", "41", "3260"],
          ["Outras", "37", "2940"],
        ]),
      ),
      agent("nilo"),
      24,
    );
    keep("f-vitrine", await picture(api, "f-vitrine", "vitrine-de-natal.png", PICTURES.gift, null), ana, 118);
    keep(
      "f-kits",
      await written("slides", "Kits 2027", deck("night", "Kits 2027", "12 caixas, uma por mês")),
      agent("mel"),
      DAY + 2 * HOUR,
    );
    keep(
      "f-feira",
      await written(
        "canvas",
        "Ideias para a feira",
        board([
          ["Barraca com teto de fitas", "yellow", 40, 40],
          ["Embrulho na hora", "blue", 330, 90],
          ["Música ao vivo?", "pink", 150, 260],
        ]),
      ),
      me,
      2 * DAY + 40,
    );
    keep(
      "f-contrato",
      await written("document", "Contrato do papel", doc(CONTRACT)),
      agent("otto"),
      2 * DAY + 3 * HOUR,
      {
        sharing: { mode: "people", userIds: ["u-walter"], roleIds: [] },
        access: {
          place: "edit",
          workspace: "none",
          users: [{ id: "u-walter", level: "edit" }],
          roles: [],
          agents: "none",
          agentRows: [],
          limited: false,
        },
      } as Partial<Artifact>,
    );
    keep("f-fitas", await picture(api, "f-fitas", "fitas-novas.jpg", PICTURES.ribbons, null), joao, 3 * DAY);
    const promo = await api.artifacts.create(ORG_ID, {
      title: "Página da semana da fita",
      content: { kind: "html", html: PROMO },
    });
    keep("f-promo", promo.id, agent("tito"), 4 * DAY);
    const diff = await api.artifacts.create(ORG_ID, {
      title: "Frete por peso na finalização",
      content: { kind: "diff", files: [{ path: "src/frete.ts", patch: DIFF }] } as never,
    });
    keep("f-frete", diff.id, agent("tito"), 5 * DAY);
    keep("f-proposta", await sent(api, "proposta-da-grafica.pdf", "application/pdf", null), bia, 6 * DAY);
    keep("f-zip", await sent(api, "fotos-da-feira-de-setembro.zip", "application/zip", null), caio, 8 * DAY);
    keep(
      "f-csv",
      await sent(
        api,
        "clientes-de-santos.csv",
        "text/csv",
        null,
        "Nome,Bairro,Pedidos\nLoja Mirante,Gonzaga,12\nCasa Azul,Embaré,9\nAteliê Sol,Boqueirão,7\nCafé Porto,Centro,4\n",
      ),
      agent("luma"),
      9 * DAY,
    );
    keep("f-ata", await written("document", "Ata da reunião de setembro", doc(MINUTES)), bia, 16 * DAY);

    keep(
      "f-posts",
      await written("document", "Calendário de posts", doc(POSTS), campaigns),
      agent("mel"),
      3 * HOUR,
    );
    keep(
      "f-verba",
      await written(
        "spreadsheet",
        "Verba das campanhas",
        sheet("2026", [
          ["Campanha", "Previsto", "Gasto"],
          ["Primavera", "1200", "1140"],
          ["Feira", "800", "655"],
          ["Natal", "2400", "310"],
        ]),
        campaigns,
      ),
      agent("otto"),
      DAY + HOUR,
    );
    keep("f-banner", await picture(api, "f-banner", "banner-de-natal.png", PICTURES.gift, campaigns), ana, 5 * DAY);
    keep("f-foto-1", await picture(api, "f-foto-1", "prateleira.png", PICTURES.gift, photos), ana, 2 * DAY);
    keep("f-foto-2", await picture(api, "f-foto-2", "rolos-de-fita.png", PICTURES.ribbons, photos), joao, 3 * DAY);

    const writes: LivePresent[] = [{ kind: "agent", id: "flor", mode: "editing" }];
    live.presence.set(menu, writes);
    live.presence.set(sales, [{ kind: "person", id: "u-ana", mode: "viewing" }]);
  }

  return ids;
}
