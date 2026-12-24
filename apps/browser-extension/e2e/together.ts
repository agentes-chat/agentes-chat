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
const fixture = await browserFixture(["Mel", "Nina", "Otto", "Rui", "Tina"], {
  env: { PUBLIC_URL: origin },
  // The judge, for a control named in words the page doesn't use.
  judge: (kind, id, state) => {
    if (kind !== "screen_target" || state.target !== "Show the menu") return undefined;
    const { elements } = state.screen as { elements: string };
    return id === "which" ? /(e\d+): .*Abrir menu/.exec(elements)?.[1] : id === "present" ? 1 : 0;
  },
});
const { t, api, owner, agentIds, paired, working } = fixture;
const site = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () => new Response(Bun.file(resolve(import.meta.dir, "product.html"))),
});
const url = `http://localhost:${site.port}/produto`;
const server = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 120, fetch: (r) => t.app.fetch(r) });
const voices = ["Baixo", "Melodia"].map(
  (name) =>
    `<div><b>${name}</b><label>Timbre <select><option>Piano</option><option>Sino</option></select></label></div>`,
);
const editor = `<main><p id="now"></p><label>Nome <input id="name"></label>${[1, 2, 3, 4]
  .map((n) => `<button class="clip" data-n="${n}">Cena ${n}</button>`)
  .join("")}<div>${Array.from(
  { length: 32 },
  (_, i) => `<button class="step" aria-pressed="false" aria-label="Bumbo, passo ${i + 1}"></button>`,
).join("")}</div>${voices.join("")}<button id="open">Abrir menu</button></main>`;
const editorScript = `
let picked;
for (const clip of document.querySelectorAll(".clip")) clip.ondblclick = () => {
  setTimeout(() => { picked = clip; document.querySelector("#now").textContent = "Editando cena " + clip.dataset.n;
    document.querySelector("#name").value = clip.dataset.name ?? ""; }, 60);
};
document.querySelector("#name").oninput = (e) => { if (picked) picked.dataset.name = e.target.value; };
for (const step of document.querySelectorAll(".step")) step.onclick = () =>
  step.setAttribute("aria-pressed", String(step.getAttribute("aria-pressed") !== "true"));
const main = document.querySelector("main");
document.querySelector("#open").onclick = () => {
  main.setAttribute("aria-hidden", "true");
  document.body.insertAdjacentHTML("beforeend", '<div role="menu"><button role="menuitem">Copiar</button></div>');
};
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  document.querySelector("[role=menu]")?.remove();
  main.removeAttribute("aria-hidden");
});`;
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
  // An editor: one selection for everybody, a grid of steps, two controls of one name and a menu over the page.
  await page.evaluate(`document.body.innerHTML = ${JSON.stringify(editor)}`);
  await page.addScriptTag({ content: editorScript });
  const grid = await ask(2, { action: "read" });
  assert(grid.content.includes('32 button in a row, "Bumbo, passo 1" to "Bumbo, passo 32"'), grid.content);
  const clips = ["Praia", "Ondas", "Farol", "Dunas"];
  const renamed = await Promise.all(
    clips.map((clip, i) =>
      ask(i, {
        alone: true,
        steps: [
          { action: "double_click", on: `Cena ${i + 1}` },
          { action: "wait", text: `Editando cena ${i + 1}` },
          { action: "fill", on: "Nome", text: clip },
        ],
      }),
    ),
  );
  for (const [i, said] of renamed.entries()) assert(!said.isError, `alone ${i}: ${said.content}`);
  const named = await page.evaluate("[...document.querySelectorAll('.clip')].map((c) => c.dataset.name).join()");
  assert.equal(named, clips.join());
  const unsaid = await ask(3, { action: "select", on: "Timbre", text: "Sino" });
  assert(grid.content.includes('select "Timbre" by "'), grid.content);
  assert(unsaid.isError && unsaid.content.includes("Melodia"), unsaid.content);
  const chosen = await ask(3, { action: "select", on: "Timbre", in: "Melodia", text: "Sino" });
  assert(!chosen.isError, chosen.content);
  assert.equal(
    await page.evaluate("[...document.querySelectorAll('select')].map((s) => s.value).join()"),
    "Piano,Sino",
  );
  const part = await ask(3, { action: "read", on: "Timbre", in: "Baixo" });
  assert(part.content.includes("Around “Timbre”"), part.content);
  // What somebody else selected meanwhile is never written over: the field no longer holds what this agent saw.
  await ask(0, {
    steps: [{ action: "double_click", on: "Cena 1" }, { action: "wait", text: "Editando cena 1" }, { action: "read" }],
  });
  await ask(1, { action: "double_click", on: "Cena 3" });
  const astray = await ask(0, { action: "fill", on: "Nome", text: "Enseada" });
  assert(astray.isError && astray.content.includes("Farol") && astray.content.includes("again"), astray.content);
  const right = await ask(0, {
    alone: true,
    steps: [
      { action: "double_click", on: "Cena 1" },
      { action: "wait", text: "Editando cena 1" },
      { action: "fill", on: "Nome", text: "Enseada" },
    ],
  });
  assert(!right.isError, right.content);
  const kept = await page.evaluate("[...document.querySelectorAll('.clip')].map((c) => c.dataset.name).join()");
  assert.equal(kept, "Enseada,Ondas,Farol,Dunas");
  // A menu one of them left open is closed for the next one's turn, and Escape alone closes it too.
  assert(!(await ask(0, { action: "click", on: "Abrir menu" })).isError);
  const past = await ask(1, { alone: true, steps: [{ action: "click", on: "Bumbo, passo 5" }] });
  assert(!past.isError, past.content);
  await ask(0, { action: "click", on: "Abrir menu" });
  const closed = await ask(0, {
    steps: [
      { action: "press", key: "Escape" },
      { action: "click", on: "Bumbo, passo 9" },
    ],
  });
  assert(!closed.isError, closed.content);
  const steps = await ask(2, { action: "read" });
  assert(steps.content.includes("pressed: 5, 9"), steps.content);
  const meant = await ask(0, {
    steps: [
      { action: "click", on: "Show the menu" },
      { action: "click", on: "Copiar" },
    ],
  });
  assert(!meant.isError && meant.content.includes("“Show the menu” is"), meant.content);
  console.log(`a control found by meaning: ${meant.ms} ms`);
  await ask(0, { action: "press", key: "Escape" });
  // Two of them go to open the same menu: it stays open for both. Whoever saw it open closes it with its click.
  await page.evaluate(
    `document.body.insertAdjacentHTML("beforeend", '<nav aria-busy="true"></nav><button aria-expanded="false">Nova faixa</button><p hidden>Pandeiro</p>');
     const more = document.querySelector("[aria-expanded]");
     more.onclick = () => { const open = more.ariaExpanded !== "true"; more.ariaExpanded = String(open); more.nextElementSibling.hidden = !open }`,
  );
  const menu = () => page.evaluate<string>("document.querySelector('[aria-expanded]').ariaExpanded");
  const both = await Promise.all([0, 1].map((i) => ask(i, { action: "click", on: "Nova faixa" })));
  assert.equal(await menu(), "true");
  assert(
    both.some((said) => said.content.includes("open already")),
    both.map((said) => said.content).join(),
  );
  // Clicked again to use what it holds: it isn't closed first.
  await page.evaluate(
    "{ const m = document.querySelector('[aria-expanded]'); m.setAttribute('aria-controls', 'more'); m.nextElementSibling.outerHTML = '<p id=\"more\"><button onclick=\"this.textContent += 1\">Pandeiro</button></p>' }",
  );
  const picked = await ask(0, { steps: ["Nova faixa", "Pandeiro"].map((on) => ({ action: "click", on })) });
  assert(!picked.isError && (await menu()) === "true", picked.content);
  assert(picked.content.includes("open already"), picked.content);
  await ask(0, { action: "click", on: "Nova faixa" });
  assert.equal(await menu(), "false");
  // It goes on with what it saw in a menu somebody closed, by name or by a handle whose control was drawn again.
  const again = await ask(0, { action: "click", on: "Pandeiro1" });
  assert(!again.isError && (await menu()) === "true", again.content);
  const list = await ask(0, { action: "read" });
  const ref = /(e\d+) button "Pandeiro/.exec(list.content)?.[1];
  assert(ref, list.content);
  await page.evaluate("{ const p = document.querySelector('#more'); p.innerHTML = String(p.innerHTML) }");
  const redrawn = await ask(0, { action: "click", ref });
  assert(!redrawn.isError, redrawn.content);
  // A list whose items each fill one panel: whoever selected an item writes in its panel, whatever the others select.
  await page.evaluate(
    `document.body.insertAdjacentHTML("beforeend", '<section><button class="layer" aria-pressed="false">Camada céu</button><button class="layer" aria-pressed="false">Camada mar</button><h3>Painel · <b>nada</b></h3><div id="panel"></div></section>');
     const texts = {}; window.texts = texts; const layers = [...document.querySelectorAll(".layer")];
     for (const layer of layers) layer.onclick = () => { const on = layer.ariaPressed !== "true";
       for (const other of layers) other.ariaPressed = String(other === layer && on);
       const key = layer.textContent; document.querySelector("h3 b").textContent = on ? key : "nada";
       document.querySelector("#panel").innerHTML = on ? '<label>Legenda <input></label><button>Limpar legenda</button>' : "";
       const field = document.querySelector("#panel input"); if (!field) return;
       field.value = texts[key] ?? ""; field.oninput = () => { texts[key] = field.value };
       document.querySelector("#panel button").onclick = () => { texts[key] = field.value = "" } }`,
  );
  const layer = (i: number, on: string) =>
    ask(i, { alone: true, steps: [{ action: "click", on }, { action: "read" }] });
  const sky = await layer(0, "Camada céu");
  await layer(1, "Camada mar");
  const field = /(e\d+) text "Legenda"/.exec(sky.content)?.[1];
  assert(field, sky.content);
  const wrote = await Promise.all([
    ask(0, { action: "fill", ref: field, text: "Azul claro" }),
    ask(1, { action: "fill", on: "Legenda", text: "Verde" }),
  ]);
  assert(!wrote.some((said) => said.isError), wrote.map((said) => said.content).join());
  const texts = () => page.evaluate("JSON.stringify(window.texts)");
  assert.deepEqual(JSON.parse(String(await texts())), { "Camada céu": "Azul claro", "Camada mar": "Verde" });
  // Its own next choice is its own: the first item doesn't come back.
  await ask(0, { action: "click", on: "Camada céu" });
  const next = await ask(0, {
    steps: [
      { action: "click", on: "Camada mar" },
      { action: "fill", on: "Legenda", text: "Verde escuro" },
    ],
  });
  assert(!next.isError, next.content);
  assert.deepEqual(JSON.parse(String(await texts())), { "Camada céu": "Azul claro", "Camada mar": "Verde escuro" });
  const heading = await ask(0, { action: "read", on: "Painel ·" });
  assert(!heading.isError && heading.content.includes("Around “Painel ·”"), heading.content);
  // A choice the page draws itself takes one step, as the browser's own does.
  await page.evaluate(
    `document.body.insertAdjacentHTML("beforeend", '<button role="combobox" aria-label="Entrada" aria-expanded="false">Nenhuma</button>');
     const box = document.querySelector("[role=combobox]"); box.onclick = () => { box.ariaExpanded = "true"; setTimeout(() => {
       document.body.insertAdjacentHTML("beforeend", '<div role="listbox"><div role="option">Surgir</div><div role="option">Surgir de baixo</div></div>');
       for (const o of document.querySelectorAll("[role=option]")) o.onclick = () => { box.textContent = o.textContent; box.ariaExpanded = "false"; document.querySelector("[role=listbox]").remove() } }, 80) }`,
  );
  const drawn = await ask(1, { action: "select", on: "Entrada", text: "Surgir" });
  assert(!drawn.isError, drawn.content);
  assert.equal(await page.evaluate("document.querySelector('[role=combobox]').textContent"), "Surgir");
  // A name that isn't there keeps nobody waiting, on a page that always says it is loading something too.
  const missing = await ask(1, { action: "click", on: "Reco-reco" });
  assert(missing.isError && missing.ms < 3_500, `${missing.ms} ms`);
  const row = await ask(2, { action: "click", on: "Bumbo, passo {20-23}" });
  assert(row.content.includes("“Bumbo, passo 20”, “Bumbo, passo 21”"), row.content);
  console.log("AN EDITOR WITH ONE SELECTION: ok");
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
