import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import { chromium } from "playwright-core";
import { readZip } from "../../../packages/engine/src/zip";
import { fixture } from "./fixture";
import { allowHost, dismissDownload, picture, sidePanel, toolbar, until } from "./panel";

// Chromium loads unpacked folders at startup. Use the ZIP a person receives and compare the download to these bytes.
const archive = await Bun.file(resolve(import.meta.dir, "../.data/agentes-chat-chromium.zip")).bytes();
const dist = mkdtempSync(resolve(tmpdir(), "agentes-browser-"));
process.once("exit", () => rmSync(dist, { recursive: true, force: true }));
for (const { path, data } of readZip(archive, { maxFiles: 200, maxBytes: 12_000_000 })) {
  const file = resolve(dist, path);
  assert(file.startsWith(dist + sep));
  await Bun.write(file, data);
}
assert(await Bun.file(resolve(dist, "manifest.json")).exists());
const manual = process.env.EXTENSION_MANUAL === "1";
const dark = process.env.EXTENSION_DARK === "1";
const t = await fixture();
const { origin, orgId, model, site } = t;
const ctx = await chromium.launchPersistentContext("", {
  executablePath: process.env.CHROME_BIN,
  channel: "chromium",
  headless: false,
  locale: "pt-BR",
  colorScheme: dark ? "dark" : "light",
  viewport: null,
  args: [
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
    "--window-size=1440,970",
    "--window-position=0,0",
    "--lang=pt-BR",
    ...(dark ? ["--force-dark-mode"] : []),
  ],
});
const log: string[] = [];
ctx.on("weberror", (err) => log.push(err.error().message));
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.setDefaultTimeout(9_000);
let panel: Awaited<ReturnType<typeof sidePanel>> | undefined;
try {
  // Keep the demo isolated, including the app's optional update check.
  await ctx.route(/^https?:\/\//, (route) =>
    [origin, site].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort(),
  );
  await ctx.addCookies(
    t.owner
      .cookie()
      .split("; ")
      .map((x) => ({ name: x.slice(0, x.indexOf("=")), value: x.slice(x.indexOf("=") + 1), url: origin })),
  );
  await page.goto(`${origin}/org/${orgId}/settings/devices`);
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
  await button("Conectar um dispositivo").click();
  await button(/^Navegador/).click();
  const download = page.getByRole("link", { name: "Baixar extensão" });
  {
    await download.waitFor();
    await picture("00-baixar");
    const pending = page.waitForEvent("download", { timeout: 10000 });
    await download.click();
    const file = await pending;
    assert.equal(file.suggestedFilename(), "agentes-chat-chromium.zip");
    const bytes = await Bun.file(await file.path()).bytes();
    assert(Buffer.from(bytes).equals(archive), "Rebuild the web app after the extension");
    await page.getByText(/Ative o Modo do desenvolvedor/).waitFor();
    dismissDownload();
    await picture("00-instalar");
    await button("Já instalei").click();
    console.log("Downloaded the exact local build from Devices");
  }
  await button("Usar código").waitFor();
  assert.equal(await page.locator("[role=dialog] pre").count(), 0);
  let code = "";
  if (manual) {
    await button("Usar código").click();
    const shown = await page.locator("dialog pre, [role=dialog] pre").innerText();
    assert(shown.startsWith(`${origin} acbp_`), "Expected the pairing address of the local fixture");
    await button("Copiar").click();
    await button("Copiado").waitFor();
    // Let the real copy gesture finish first. Only the loopback test page reads back the isolated X11 clipboard.
    await ctx.grantPermissions(["clipboard-read"], { origin });
    code = await page.evaluate<string>("navigator.clipboard.readText()");
    await ctx.clearPermissions();
    assert(code === shown, "Copy must preserve the exact pairing text");
  }
  panel = await sidePanel(ctx, page);
  const { has, click, enter, sw } = panel;
  const { evaluate } = panel;
  const geometry = async () => {
    const size = await evaluate<{ width: number; scroll: number; theme: string }>(
      `({width:innerWidth,scroll:document.documentElement.scrollWidth,theme:document.documentElement.dataset.theme})`,
    );
    assert(size.scroll <= size.width, "Panel overflow");
    assert.equal(size.theme, dark ? "dark" : "light");
    return size;
  };
  console.log("Panel", await geometry(), await page.evaluate("navigator.userAgent"));
  await has("Usar outro código");
  await has(origin);
  await picture("01-conectar");
  if (manual) {
    await click("Usar outro código");
    await enter("#pairing", code);
  } else assert(!(await evaluate<boolean>("!!document.querySelector('input')")));
  console.log(manual ? "Manual pairing" : "No-copy pairing from the owner’s Devices dialog");
  await click("Conectar");
  await allowHost();
  await has("Navegador conectado");
  const agent = page.getByRole("switch", { name: "Dev", exact: true });
  await agent.waitFor();
  assert.equal(await agent.getAttribute("aria-checked"), "false");
  await agent.click();
  await geometry();
  await picture("02-permissao");
  await button("Salvar").click();
  await has("Abrir no app");
  await picture("02-pronto");
  assert(!(await panel.evaluate<boolean>("!!document.querySelector('textarea')")));
  await button("Meu navegador").waitFor();
  console.log("Paired and explicitly granted Dev");
  const work = await ctx.newPage();
  await work.goto(site);
  await work.bringToFront();
  toolbar();
  await has("Compartilhar esta aba");
  await picture("02-escolher");
  await click("Compartilhar esta aba");
  await has("Parar de compartilhar");
  await work.locator("html > div").waitFor();
  await geometry();
  await picture("03-compartilhada");
  const opening = ctx.waitForEvent("page", { timeout: 10000 });
  await click("Conversar no app");
  const dm = await opening;
  dm.setDefaultTimeout(12000);
  await dm.waitForURL(`${origin}/org/${orgId}/dm/agent/${t.agentId}`);
  const composer = dm.locator(".ac-composer textarea:visible").first();
  const tell = async (text: string, stayInApp = false) => {
    await dm.bringToFront();
    await composer.fill(text);
    await composer.press("Enter");
    await dm.locator(".channel__messages .ac-msg").filter({ hasText: text }).last().waitFor();
    if (!stayInApp) await work.bringToFront();
  };
  const approval = async (label: string) => {
    await has("Permitir uma vez");
    await has(label);
    await geometry();
  };
  const allow = () => click("Permitir uma vez");
  const answer = async (text: string) => {
    await dm.bringToFront();
    await dm.locator(".channel__messages .ac-msg").filter({ hasText: text }).last().waitFor();
    if (model.error) throw model.error;
    await work.bringToFront();
    console.log("DM", text);
  };
  const reveal = async () => {
    await has("Ver aba");
    assert(await dm.evaluate("document.visibilityState==='visible'"));
    await click("Ver aba");
    await until(() => work.evaluate<boolean>("document.visibilityState==='visible'"), "the requested tab in front");
  };
  // Inspect the painted cursor in the extension's own world. The underlying control must still receive pointer events.
  const cursor = async (target: "button" | "input" | "hidden") => {
    const tabId = await sw.evaluate<number>(
      `chrome.tabs.query({active:true,lastFocusedWindow:true}).then(([tab])=>tab.id)`,
    );
    const read = () =>
      sw.evaluate<string>(`chrome.scripting.executeScript({
      target:{tabId:${tabId}}, func:()=>{
        const root = chrome.dom.openOrClosedShadowRoot(document.querySelector("html > div"));
        const arrow = root.querySelector(".brw-cur__arrow");
        if (!arrow.getClientRects().length) return "hidden";
        if (root.querySelector(".brw-cur__who b").textContent !== "Dev") return "wrong agent";
        const {x,y} = arrow.getBoundingClientRect();
        return document.elementFromPoint(x,y)?.localName;
      }
    }).then(([r])=>r.result)`);
    await until(async () => (await read()) === target, `agent cursor: ${target}`);
  };
  const task = "Revisar a proposta";
  const done = "Adicionei “Revisar a proposta” à lista de hoje e conferi que ela aparece em Projetos.";
  model.plan(
    [
      { action: "devices" },
      { action: "tabs" },
      { action: "read" },
      { action: "fill", label: "Nova tarefa", text: task },
      { action: "read" },
      { action: "click", label: "Adicionar" },
      { action: "read" },
    ],
    done,
  );
  await tell("Adicione “Revisar a proposta” à lista de hoje na aba que compartilhei.", true);
  await approval("Posso preencher “Nova tarefa”?");
  await picture("04-ver-aba");
  await reveal();
  await cursor("input");
  await picture("04-preencher");
  assert.equal(await work.locator("input").inputValue(), "");
  await allow();
  await approval("Posso clicar em “Adicionar”?");
  assert.equal(await work.locator("input").inputValue(), task);
  await cursor("button");
  await picture("05-confirmar");
  await allow();
  await work.getByText(task, { exact: false }).waitFor();
  await answer(done);
  assert.equal(model.results.length, 7);
  assert(model.results.at(-1)?.content.includes(task));
  await geometry();
  await picture("06-concluida");
  await dm.bringToFront();
  await picture("06-resposta-app");
  await work.bringToFront();
  console.log("Created the task through a real browser form");

  const received = "Recebi a captura que você aprovou.";
  model.plan([{ action: "tabs" }, { action: "screenshot" }], received);
  await tell("Mostre uma captura da aba compartilhada.", true);
  await has("Ver aba");
  assert(!(await panel.text()).includes("Permitir uma vez"));
  await reveal();
  await approval("Posso tirar uma captura desta aba?");
  toolbar();
  await Bun.sleep(300);
  await allow();
  await has("Enviar esta captura?");
  await geometry();
  await until(
    () =>
      evaluate<boolean>(
        `(()=>{const c=document.querySelector('.capture');return c?.querySelector('img')?.complete && c.scrollHeight <= c.clientHeight+1;})()`,
      ),
    "full preview without scrolling",
  );
  await picture("07-captura");
  await click("Enviar imagem");
  await until(async () => model.results.length === 2, "image delivery while the shared tab is still in front");
  await answer(received);
  assert.equal(model.results.at(-1)?.images?.length, 1);

  const stop = "Parei. O campo continua vazio.";
  model.plan(
    [{ action: "tabs" }, { action: "read" }, { action: "fill", label: "Nova tarefa", text: "Enviar a proposta" }],
    stop,
  );
  await tell("Prepare uma segunda tarefa, sem confirmar.");
  await approval("Posso preencher “Nova tarefa”?");
  await click("Negar");
  await answer(stop);
  await cursor("hidden");
  assert(model.results.at(-1)?.isError);
  assert.equal(await work.locator("input").inputValue(), "");
  console.log("Denial blocked a write");

  const stale = "O botão mudou e eu não cliquei.";
  model.plan([{ action: "tabs" }, { action: "read" }, { action: "click", label: "Adicionar" }], stale);
  await tell("Confira o botão de adicionar.");
  await approval("Posso clicar em “Adicionar”?");
  await work.evaluate("document.querySelector('button').replaceWith(document.querySelector('button').cloneNode(true))");
  await allow();
  await answer(stale);
  assert(model.results.at(-1)?.isError);
  assert.equal(await work.locator("li").count(), 3);
  console.log("A replaced control could not use the approval");

  await work.evaluate(
    `document.body.insertAdjacentHTML("beforeend",'<input type="password" value="private-example" aria-label="private-label"><label>Anotação<textarea>private-note</textarea><span data-private>private-only</span></label>')`,
  );
  const blocked = "Essa página tem campos privados. A captura foi bloqueada.";
  model.plan([{ action: "tabs" }, { action: "read" }, { action: "screenshot" }], blocked);
  await tell("Confira se posso capturar a página com esse formulário.");
  await answer(blocked);
  assert(!model.results[1]?.content.includes("private-"));
  assert(model.results[2]?.isError);
  assert(!model.results[2]?.images?.length);
  console.log("Secret values and private controls stayed out of the result");
  await work.evaluate(
    "document.querySelectorAll('input[type=password],textarea,[data-private]').forEach(el=>el.remove())",
  );

  const moved = "A página mudou antes da aprovação.";
  model.plan(
    [{ action: "tabs" }, { action: "read" }, { action: "fill", label: "Nova tarefa", text: "Não executar" }],
    moved,
  );
  await tell("Comece outra tarefa na página atual.");
  await approval("Posso preencher “Nova tarefa”?");
  await work.goto(`${site}/reload`);
  await answer(moved);
  assert(model.results.at(-1)?.isError);
  assert.equal(await work.locator("input").inputValue(), "");
  await work.locator("html > div").waitFor();
  await cursor("hidden");
  console.log("Changing the document canceled the pending action and removed the cursor");

  const paused = "Controle devolvido.";
  model.plan(
    [{ action: "tabs" }, { action: "read" }, { action: "fill", label: "Nova tarefa", text: "Não executar" }],
    paused,
  );
  await tell("Comece outra tarefa e aguarde minha aprovação.");
  await approval("Posso preencher “Nova tarefa”?");
  await work.locator("html > div").click();
  await has("Retomar");
  await answer(paused);
  assert(model.results.at(-1)?.isError);
  assert.equal(await work.locator("input").inputValue(), "");
  await geometry();
  await picture("08-controle");
  await click("Retomar");
  await has("Compartilhar esta aba");
  console.log("Takeover canceled the waiting action and stopped sharing");

  const closed = "Abri a nova aba, selecionei Equipe e fechei só essa aba.";
  model.plan(
    [
      { action: "open", url: `${site}/new` },
      { action: "navigate", url: `${site}/next` },
      { action: "focus" },
      { action: "scroll", pixels: 100 },
      { action: "read" },
      { action: "select", label: "Área", text: "Equipe" },
      { action: "read" },
      { action: "press", label: "Nova tarefa", key: "Tab" },
      { action: "close" },
    ],
    closed,
  );
  await tell("Abra outra aba da lista, selecione Equipe e depois feche a aba nova.");
  await approval("Posso abrir este site em outra aba?");
  const opened = ctx.waitForEvent("page", { timeout: 9000 });
  await allow();
  await allowHost();
  const other = await opened;
  await approval("Posso ir para esta página?");
  await allow();
  await approval("Posso trazer esta aba para frente?");
  await allow();
  await approval("Posso selecionar esta opção em “Área”?");
  await allow();
  await approval("Posso pressionar esta tecla");
  assert.equal(await other.locator("select").inputValue(), "Equipe");
  await allow();
  await approval("Posso fechar esta aba?");
  assert(model.results[3]?.content.includes("Scrolled to 100."));
  assert(await other.evaluate("document.activeElement===document.querySelector('select')"));
  await allow();
  await answer(closed);
  assert.equal(model.results.length, 9);
  assert(!model.results.some((result) => result.isError));
  assert(other.isClosed() && !work.isClosed());
  await until(
    async () => !(await sw.evaluate<boolean>("chrome.permissions.contains({origins:['http://localhost/*']})")),
    "drop permission for the closed site",
  );
  console.log("Open, navigate, focus, scroll, select, press and close completed");

  await work.bringToFront();
  toolbar();
  await click("Compartilhar esta aba");
  await work.locator("html > div").waitFor();
  const revoked = "O acesso foi removido.";
  model.plan(
    [{ action: "tabs" }, { action: "read" }, { action: "fill", label: "Nova tarefa", text: "Não executar" }],
    revoked,
  );
  await tell("Prepare uma tarefa antes de eu retirar o acesso.");
  await approval("Posso preencher “Nova tarefa”?");
  await page.bringToFront();
  await button("Meu navegador").click();
  await agent.click();
  await button("Salvar").click();
  await has("Navegador conectado");
  assert(!(await panel.text()).includes("Permitir uma vez"));
  await work.locator("html > div").waitFor({ state: "detached" });
  assert.equal(await work.locator("input").inputValue(), "");
  await until(async () => model.results.at(-1)?.isError, "agent grant revoked");
  console.log("Revoking the agent in Devices canceled the live request");

  await button("Meu navegador").click();
  await button("Remover").click();
  await button("Remover").click();
  await has("Este navegador foi desconectado");
  await geometry();
  await picture("09-desconectado");
  const local = await sw.evaluate<{ credential?: unknown }>("chrome.storage.local.get('credential')");
  assert(!local.credential);
  await until(
    async () => !(await sw.evaluate<string[]>("chrome.permissions.getAll().then(p => p.origins)")).length,
    "release site permissions",
  );
  assert.deepEqual(log, []);
  console.log("Disconnected and cleared the credential");
} catch (error) {
  await picture("failure");
  console.error(
    "App",
    page.url(),
    (
      await page
        .locator("body")
        .innerText()
        .catch(() => "")
    )
      .slice(-590)
      .replace(/acbp_[\w-]+/g, "…"),
  );
  console.error("Panel", await panel?.text().catch(() => ""), log, model.error);
  for (const tab of ctx.pages())
    if (tab.url().includes("/dm/"))
      console.error(
        "Conversation",
        (
          await tab
            .locator("body")
            .innerText()
            .catch(() => "")
        ).slice(-500),
      );
  throw error;
} finally {
  await ctx.close();
  await t.close();
}
