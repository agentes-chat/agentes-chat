import assert from "node:assert/strict";
import { resolve } from "node:path";
import { browserFixture } from "../../server/test/browser-fixture";
import { launch } from "./launch";

/**
 * Six agents fill one page in the same tab at the same time, in a real browser with the real extension and server. Only
 * the models are missing: each agent's plan is written here. Prints how long everything took.
 */
const port = Number(process.env.EXTENSION_TEST_PORT ?? 49784);
const origin = `http://127.0.0.1:${port}`;
const fixture = await browserFixture(["Mel", "Nina", "Otto", "Rui", "Tina"], { env: { PUBLIC_URL: origin } });
const { t, api, owner, agentIds, paired, working } = fixture;
const site = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () => new Response(Bun.file(resolve(import.meta.dir, "product.html"))),
});
const url = `http://localhost:${site.port}/produto`;
const server = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 120, fetch: (r) => t.app.fetch(r) });
const ctx = await launch();
try {
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(url);
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  const popup = await ctx.newPage();
  await popup.goto(`chrome-extension://${new URL(sw.url()).host}/panel.html`);
  const tell = <T>(message: object) => popup.evaluate<T>(`chrome.runtime.sendMessage(${JSON.stringify(message)})`);
  const agents = await Promise.all(agentIds.map((agent) => working(agent)));
  // This browser in place of the fixture's own.
  const { code } = (await (await owner(`${api}/devices/browsers`, { json: { agentIds } })).json()) as { code: string };
  await owner(`${api}/devices/browsers/${paired.id}`, { method: "DELETE" });
  assert((await tell<{ ok: boolean }>({ type: "pair", pairing: `${origin} ${code}`, name: "Work" })).ok, "pair");
  for (let i = 0; i < 40; i++) {
    const { value } = await tell<{ value?: { online?: boolean } }>({ type: "view" });
    if (value?.online) break;
    await Bun.sleep(100);
  }
  const tabId = await popup.evaluate<number>(`chrome.tabs.query({url:${JSON.stringify(`${url}*`)}}).then(([t])=>t.id)`);
  // Sharing takes the tab in front.
  await page.bringToFront();
  for (const agentId of agentIds) {
    const shared = await tell<{ ok: boolean; issue?: string }>({
      type: "share",
      agentIds: [agentId],
      tabId,
      origin: new URL(url).origin,
    });
    assert(shared.ok, `share: ${shared.issue}`);
  }
  const plans = [
    [
      { action: "fill", on: "Nome do produto", text: "Vaso Orla de cerâmica" },
      { action: "fill", on: "Marca", text: "Aurora" },
      { action: "select", on: "Categoria", text: "Casa" },
    ],
    [
      { action: "fill", on: "Preço de venda", text: "189,90" },
      { action: "fill", on: "Custo", text: "74,00" },
      { action: "click", on: "Calcular margem" },
    ],
    [
      { action: "fill", on: "Texto da descrição", text: "Feito à mão, com esmalte azul e base sem brilho." },
      { action: "fill", on: "Resumo para o Google", text: "Vaso de cerâmica feito à mão." },
    ],
    [
      { action: "fill", on: "Código", text: "VAS-014" },
      { action: "fill", on: "Quantidade", text: "24" },
      { action: "select", on: "Depósito", text: "Recife" },
    ],
    ["Azul", "Areia", "Grafite"].flatMap((text) => [
      { action: "fill", on: "Nova cor", text },
      { action: "click", on: "Adicionar cor" },
      { action: "wait", text },
    ]),
    [
      { action: "fill", on: "Peso em gramas", text: "850" },
      { action: "fill", on: "Prazo em dias", text: "4" },
      { action: "click", on: "Consultar frete" },
      { action: "wait", text: "R$ 18,90" },
    ],
  ];
  type Said = { ms: number; content: string; isError?: boolean };
  const ask = async (i: number, input: Record<string, unknown>): Promise<Said> => {
    const from = performance.now();
    const result = await agents[i]?.invoke(input);
    if (result?.type !== "result") throw new Error(`agent ${i}: ${result?.type}`);
    return { ms: Math.round(performance.now() - from), content: result.output.content, isError: result.output.isError };
  };
  const show = (name: string, { ms, content, isError }: Said) =>
    console.log(`${name}: ${ms} ms${isError ? " FAILED" : ""}\n${content.slice(0, 1400)}\n`);
  const first = await ask(0, { action: "read" });
  show("read", first);
  assert(!first.isError);
  const from = performance.now();
  const all = await Promise.all(plans.map((steps, i) => ask(i, { steps })));
  const total = Math.round(performance.now() - from);
  for (const [i, said] of all.entries()) show(`agent ${i}`, said);
  console.log(`SIX AGENTS, ${plans.flat().length} STEPS IN ONE TAB: ${total} ms`);
  assert(all.every((r) => !r.isError));
  const values = await page.evaluate<Record<string, string>>(
    `Object.fromEntries([...document.querySelectorAll("input,select,textarea")].map(e=>[e.name,e.value]).concat([["text",document.querySelector(".editor").innerText],["variants",[...document.querySelectorAll("li")].map(l=>l.textContent).join()],["freight",document.querySelector("#freight").textContent]]))`,
  );
  console.log(values);
  assert.deepEqual(values, {
    title: "Vaso Orla de cerâmica",
    brand: "Aurora",
    category: "Casa",
    price: "189,90",
    cost: "74,00",
    margin: "61%",
    seo: "Vaso de cerâmica feito à mão.",
    sku: "VAS-014",
    stock: "24",
    place: "Recife",
    variant: "",
    weight: "850",
    days: "4",
    text: "Feito à mão, com esmalte azul e base sem brilho.",
    variants: "Azul,Areia,Grafite",
    freight: "Frete a partir de R$ 18,90",
  });
  const order = await page.evaluate<[number, string][]>("window.edits");
  console.log("edits interleaved:", order.map(([, name]) => name).join(" "));
  show("what another agent hears", await ask(0, { action: "read" }));
  show("one click", await ask(1, { action: "click", on: "Publicar por R$ 4,90" }));
  await page.evaluate(
    `document.querySelector("main").insertAdjacentHTML("afterend","<table>"+Array.from({length:3000},(_,i)=>"<tr><td>Pedido "+i+"</td><td><a href='#"+i+"'>Cliente "+i+"</a></td><td><button>Ver "+i+"</button></td></tr>").join("")+"</table>")`,
  );
  const heavy = await ask(1, { action: "read" });
  console.log(`read of a page with 9,000 more cells: ${heavy.ms} ms, ${heavy.content.length} characters`);
  const deep = await ask(1, { action: "click", on: "Ver 2100" });
  show("a click by name far down it", deep);
  const leave = await ask(0, { action: "navigate", url: `${new URL(url).origin}/outro` });
  assert(leave.isError && leave.content.includes("is working in this tab"));
  show(
    "open another",
    await ask(0, {
      steps: [
        { action: "open", url: `${new URL(url).origin}/outro` },
        { action: "fill", on: "Marca", text: "Outra" },
      ],
    }),
  );
} finally {
  await ctx.close();
  await Promise.all([server.stop(true), site.stop(true)]);
  await t.close();
}
process.exit(0);
