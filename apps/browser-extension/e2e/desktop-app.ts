import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { fixture } from "./fixture";
import { launch, sessionCookies } from "./launch";
import { picture, sidePanel } from "./panel";

/**
 * A server of one's own, used through the desktop app: its owner is signed in there and not in the browser that gets
 * the extension (ADR 0303, addendum of 2026-12-22). The desktop app's window is a browser that says it is one, as the
 * app's window does to the site. Whether the installed app then opens the link is its own test (deep_link.rs).
 */
const t = await fixture();
const { origin, orgId, agentId, site } = t;
const desktop = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true });
const ctx = await launch();
try {
  const app = await desktop.newContext({ locale: "pt-BR", viewport: { width: 1280, height: 860 } });
  await app.addCookies(sessionCookies(t.owner.cookie(), origin));
  await app.addInitScript({ content: "window.__agentesDesktop={platform:'macos',signedInLink:true}" });
  const own = await app.newPage();
  own.setDefaultTimeout(9_000);
  const button = (name: string | RegExp) => own.getByRole("button", { name, exact: typeof name === "string" });
  await own.goto(`${origin}/org/${orgId}/settings/download`);
  await button("Conectar um navegador").click();
  await button("Já instalei").click();
  await own.getByRole("switch", { name: "Dev", exact: true }).click();
  await button("Continuar").click();
  const pairing = (await own.locator("[role=dialog] pre").innerText()).trim();
  assert(pairing.startsWith(`${origin} acbp_`));
  console.log("The desktop app shows its server's address and a code, never an extension it can't see");

  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(site);
  const panel = await sidePanel(ctx, page);
  const { has, click, enter, evaluate } = panel;
  const paste = async (text: string) => {
    await evaluate("document.querySelector('#pairing')?.select()");
    await enter("#pairing", text);
  };
  const disabled = () => evaluate<boolean>("document.querySelector('button[type=submit]').disabled");
  await has("Extensão do navegador");
  await has("Do agentes.chat Cloud ou do seu próprio servidor.");
  await picture("20-extensao");
  await paste("ABCD-EFGH");
  await has("Este código é para entrar na sua conta em outro dispositivo.");
  assert(await disabled());
  await picture("21-codigo-de-entrar");
  await paste(pairing.replace(origin, "http://192.0.2.10:3000"));
  await has("A extensão precisa do seu servidor num endereço https.");
  await paste(pairing);
  await has(origin);
  assert(!(await disabled()));
  await picture("22-colado");
  await click("Conectar");
  await has("Compartilhar esta aba");
  await picture("23-conectado");
  await own.getByRole("status").filter({ hasText: "Navegador conectado" }).waitFor();
  console.log("Connected with its agent, with nothing left to choose");

  await click("Compartilhar esta aba");
  await has("Parar de compartilhar");
  const opening = ctx.waitForEvent("page", { timeout: 10_000 });
  await click("Conversar no app");
  const back = await opening;
  await back.getByRole("link", { name: "Abrir o app" }).waitFor();
  const url = new URL(back.url());
  assert.equal(`${url.origin}${url.pathname}`, `${origin}/desktop/back`);
  const link = new URL(decodeURIComponent(url.hash.slice(1)));
  assert(link.href.startsWith("agenteschat://desktop/signed-in?"));
  assert.deepEqual(Object.fromEntries(link.searchParams), { server: origin, org: orgId, agent: agentId });
  assert.equal(
    await back.getByRole("link", { name: "Abrir neste navegador" }).getAttribute("href"),
    `/org/${orgId}/dm/agent/${agentId}`,
  );
  assert.equal(await back.getByRole("textbox").count(), 0, "Never a sign-in form");
  await picture("24-voltar-ao-app");
  console.log("Ask in the app goes to the desktop app, not to a web sign-in");
} catch (error) {
  await picture("failure");
  throw error;
} finally {
  await ctx.close();
  await desktop.close();
  await t.close();
}
