import assert from "node:assert/strict";
import { resolve } from "node:path";
import { eq, schema } from "../../../packages/db/src";
import { grantScopes, setApprovalWording } from "../../../packages/engine/src";
import type { ModelRequest } from "../../../packages/providers/src";
import type { FakeReply } from "../../../packages/providers/src/fake";
import { approvalWording } from "../../server/src/approval-words";
import { browser, createTestServer, seedOrg, signUp } from "../../server/test/harness";
import { launch } from "./launch";
import { pause, picture, record, sidePanel, until } from "./panel";

/**
 * One request from the panel to six agents, all at work in the same tab: the extension, its side panel, the server and
 * every agent's run are real. Only what each model answers is written here, after `THINK_MS`.
 */
const THINK_MS = Number(process.env.THINK_MS ?? 700);
const port = Number(process.env.EXTENSION_TEST_PORT ?? 49785);
const origin = `http://127.0.0.1:${port}`;
type Step = Record<string, unknown>;
const crew: { name: string; role: string; color: string; accessory?: string; steps: Step[]; says: string }[] = [
  {
    name: "Theo",
    role: "Cadastro",
    color: "amber",
    steps: [
      { action: "fill", on: "Nome do produto", text: "Vaso Orla de cerâmica" },
      { action: "fill", on: "Marca", text: "Aurora" },
      { action: "select", on: "Categoria", text: "Casa" },
    ],
    says: "Nome, marca e categoria prontos.",
  },
  {
    name: "Bia",
    role: "Preços",
    color: "teal",
    accessory: "headphones",
    steps: [
      { action: "fill", on: "Preço de venda", text: "189,90" },
      { action: "fill", on: "Custo", text: "74,00" },
      { action: "click", on: "Calcular margem" },
    ],
    says: "R$ 189,90, com margem de **61%**.",
  },
  {
    name: "Nina",
    role: "Textos",
    color: "violet",
    accessory: "bow",
    steps: [
      { action: "fill", on: "Texto da descrição", text: "Feito à mão, com esmalte azul e base sem brilho." },
      {
        action: "fill",
        on: "Resumo para o Google",
        text: "Vaso de cerâmica feito à mão, com frete para todo o Brasil.",
      },
    ],
    says: "Descrição e resumo do Google escritos.",
  },
  {
    name: "Otto",
    role: "Estoque",
    color: "sky",
    accessory: "cap",
    steps: [
      { action: "fill", on: "Código", text: "VAS-014" },
      { action: "fill", on: "Quantidade", text: "24" },
      { action: "select", on: "Depósito", text: "Recife" },
    ],
    says: "24 unidades em Recife, código VAS-014.",
  },
  {
    name: "Rui",
    role: "Variações",
    color: "rose",
    steps: ["Azul", "Areia", "Grafite"].flatMap((text) => [
      { action: "fill", on: "Nova cor", text },
      { action: "click", on: "Adicionar cor" },
      { action: "wait", text },
    ]),
    says: "Três cores: azul, areia e grafite.",
  },
  {
    name: "Tina",
    role: "Entrega",
    color: "green",
    accessory: "hat",
    steps: [
      { action: "fill", on: "Peso em gramas", text: "850" },
      { action: "fill", on: "Prazo em dias", text: "4" },
      { action: "click", on: "Consultar frete" },
      { action: "wait", text: "R$ 18,90" },
    ],
    says: "Frete a partir de R$ 18,90, em 4 dias.",
  },
];
const turns = new Map<string, number>();
const seen: string[] = [];
const PUBLISH = "Pode publicar";
function reply(req: ModelRequest): FakeReply {
  const system = typeof req.system === "string" ? req.system : req.system.map((b) => b.text).join("\n");
  const agent = crew.find((a) => new RegExp(`You are ${a.name}\\b`).test(system));
  if (!agent || !req.tools?.some((x) => x.name === "personal_browser")) return { chunks: ["OK"] };
  if (JSON.stringify(req.messages).includes(PUBLISH)) {
    const done = JSON.stringify(req.messages.at(-1)).includes("tool_result") || turns.has("published");
    if (done) return { chunks: ["", "Publicado. O vaso já está na loja."], hold: Bun.sleep(THINK_MS / 2) };
    turns.set("published", 1);
    return {
      chunks: [""],
      hold: Bun.sleep(THINK_MS),
      toolUses: [
        {
          name: "personal_browser",
          input: {
            tab: /as tab ([a-z0-9]+)/.exec(JSON.stringify(req.messages.at(-1)))?.[1],
            steps: [{ action: "click", on: "Publicar por R$ 4,90", risk: "payment" }],
            why: "É a taxa da vitrine. O cadastro está completo.",
          },
        },
      ],
    };
  }
  const turn = turns.get(agent.name) ?? 0;
  turns.set(agent.name, turn + 1);
  if (turn) {
    const result = JSON.stringify(req.messages.at(-1));
    if (/"isError":true/.test(result)) console.log(agent.name, result.slice(0, 600));
    return { chunks: ["", agent.says], hold: Bun.sleep(THINK_MS / 2) };
  }
  seen.push(JSON.stringify(req.messages.at(-1)));
  const share = /as tab ([a-z0-9]+)/.exec(seen.at(-1) ?? "")?.[1];
  return {
    chunks: [""],
    hold: Bun.sleep(THINK_MS + 120 * crew.indexOf(agent)),
    toolUses: [{ name: "personal_browser", input: { tab: share, steps: agent.steps } }],
  };
}

setApprovalWording(approvalWording);
const t = await createTestServer({ env: { ALLOW_SIGNUP: "true", PUBLIC_URL: origin }, reply });
const owner = browser(t, origin);
await signUp(owner, "ada@example.com");
const { orgId, agentId } = await seedOrg(owner);
const api = `/api/app/organizations/${orgId}`;
const [model] = await t.db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
const agentIds: string[] = [];
for (const { name, role, color, accessory = "none" } of crew) {
  const json = {
    name,
    handle: name.toLowerCase(),
    role,
    model: "claude-sonnet-5-5",
    credentialId: model?.credentialId,
    appearance: { color, eyes: "round", accessory },
  };
  const made = await owner(`${api}/agents`, { json });
  assert.equal(made.status, 201, await made.clone().text());
  agentIds.push(((await made.json()) as { id: string }).id);
}
for (const id of agentIds) await grantScopes(t.db, orgId, id, [{ connectionId: null, scope: "browser:use" }]);

const site = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () => new Response(Bun.file(resolve(import.meta.dir, "product.html"))),
});
const url = `http://localhost:${site.port}/produto`;
const server = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 120, fetch: (r) => t.app.fetch(r) });
let draining = 0;
const drains = setInterval(() => {
  if (draining > 7) return;
  draining++;
  void t.drain().finally(() => draining--);
}, 40);
const ctx = await launch();
let cut = async () => {};
try {
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(url);
  const panel = await sidePanel(ctx, page);
  const { code } = (await (await owner(`${api}/devices/browsers`, { json: { agentIds } })).json()) as { code: string };
  // Pairing has its own run (`run.ts`): here the panel asks for it at once.
  await panel.evaluate(
    `void chrome.runtime.sendMessage(${JSON.stringify({ type: "pair", pairing: `${origin} ${code}`, name: "Work" })})`,
  );
  await panel.has("Bia");
  await panel.evaluate(`void chrome.storage.local.set({ picked: ${JSON.stringify(agentIds)} })`);
  await picture("10-abrir");
  cut = record();
  await pause(1200);
  await panel.click("Escolher agente");
  await picture("11-escolher");
  await pause(500);
  await panel.choose("Todos juntos");
  await pause(400);
  await picture("12-todos");
  await panel.enter("textarea", "Cadastrem este produto e deixem pronto para publicar");
  await picture("13-pedido");
  await pause(500);
  const from = performance.now();
  await panel.press("Enter");
  const value = (name: string) => page.evaluate<string>(`document.querySelector('[name=${name}]').value`);
  for (const [i, ms] of (process.env.EXTENSION_FILM ? [] : [600, 500, 500, 600]).entries()) {
    await Bun.sleep(ms);
    await picture(`14-trabalhando-${i}`, 0);
  }
  await until(async () => (await panel.text()).includes("Frete a partir de R$ 18,90, em"), "Tina's answer", 60_000);
  for (const { says } of crew) await panel.has(says.replaceAll("*", ""));
  console.log(
    `SIX AGENTS ANSWERED ONE REQUEST: ${Math.round(performance.now() - from)} ms (each model: ${THINK_MS * 1.5} ms)`,
  );
  assert.equal(await value("title"), "Vaso Orla de cerâmica");
  assert.equal(await value("margin"), "61%");
  assert.equal(await value("stock"), "24");
  assert.match(seen[0] ?? "", /this same request/);
  await picture("15-pronto");
  await pause(2200);

  // What only the person decides: a card in the conversation, and the step goes on from there.
  await panel.click("Escolher agente");
  await pause(400);
  await panel.choose("Bia");
  await pause(500);
  await panel.enter("textarea", PUBLISH);
  await pause(400);
  await panel.press("Enter");
  await panel.has("Confirmo “Publicar por R$ 4,90”?");
  await picture("16-decidir");
  assert.equal(await page.evaluate("document.querySelector('#saved').textContent"), "");
  await pause(1500);
  await panel.click("Aprovar");
  await panel.has("Publicado. O vaso já está na loja.");
  assert.equal(await page.evaluate("document.querySelector('#saved').textContent"), "Produto publicado.");
  await picture("17-publicado");
  await pause(2200);
} catch (error) {
  await picture("99-falhou", 0);
  throw error;
} finally {
  await cut();
  clearInterval(drains);
  await ctx.close();
  await Promise.all([server.stop(true), site.stop(true)]);
}
process.exit(0);
