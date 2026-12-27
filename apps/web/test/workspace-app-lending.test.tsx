import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { WorkspaceAppAccount } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, type FakeState, ORG_ID, seedState } from "./fake-api";
import { fakeAppVersions } from "./fakes/workspace-app-versions";
import {
  type FakeAppAccess,
  fakeAccountField,
  fakeAccountOfKey,
  fakeAccounts,
  fakeAppAccess,
  fakeAppAccount,
  fakeAppEntry,
  fakeAppTools,
  fakeAppView,
  fakeLentView,
  fakeOwnAccount,
  fakeOwnAccounts,
  fakeViewRead,
  fakeWorkspaceApp,
  READY,
} from "./fakes/workspace-apps";
import { renderApp, screen, settle } from "./render";

/* What a person lends an app of their own: on its card before the page, over the page, and in their settings (ADR 0409 §8). */

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "userActivation");
});

interface Opened {
  access?: Partial<FakeAppAccess>;
  more?: Partial<FakeState>;
}
async function open(path: string, held: WorkspaceAppAccount[], { access, more }: Opened = {}) {
  const state = seedState({
    openedApps: [fakeWorkspaceApp()],
    appAccesses: [fakeAppAccess({ ...fakeAccounts(...held), ...access })],
    ...more,
  });
  const api = createFakeApi(state);
  const { router } = await renderApp(`/org/${ORG_ID}${path}`, { api });
  await settle(8);
  const calls = (method: string) =>
    state.calls.filter((c) => c.method === `workspaceApps.${method}`).map((c) => c.args.slice(2));
  return { state, api, router, calls };
}
const PAGE = "/apps/orders";
const openPage = (held: WorkspaceAppAccount[], more?: Opened) => open(PAGE, held, more);

type At = ReturnType<typeof within>;
const main = () => within(screen().getByRole("main"));
const dialog = () => within(screen().getByRole("dialog"));
const press = async (name: string | RegExp, at: At = screen()) => {
  await act(async () => fireEvent.click(at.getByRole("button", { name })));
  await settle(6);
};
const type = (label: string, value: string) =>
  act(async () => fireEvent.change(dialog().getByLabelText(label), { target: { value } }));
const fillIn = async () => {
  await type("User", "ana");
  await type("Password", "s3cret-of-ana");
  await press("Conectar", dialog());
  await press("Pronto", dialog());
};
const choose = async (level: string, at: At = screen()) => {
  await pick(/^Quando /, level, at);
};
const pick = async (what: RegExp, level: string, at: At = screen()) => {
  await act(async () => fireEvent.keyDown(at.getByRole("combobox", { name: what }), { key: "Enter" }));
  await settle(3);
  await act(async () => fireEvent.click(screen().getByRole("option", { name: level })));
  await settle(3);
};
const frame = () => document.querySelector<HTMLIFrameElement>(".app-page__frame > iframe");
/** What the open page says, right after a press of the person's in it. */
async function pageSays(message: object, pressed = true) {
  const at = frame() as HTMLIFrameElement;
  const source = { postMessage: () => {} };
  Object.defineProperty(at, "contentWindow", { value: source, configurable: true });
  Object.defineProperty(navigator, "userActivation", { value: { isActive: pressed }, configurable: true });
  fireEvent.pointerOver(at);
  for (const data of [READY, JSON.stringify({ agentes: 1, ...message })])
    await act(async () => window.dispatchEvent(new MessageEvent("message", { data, source: source as never })));
  await settle(5);
}
const CARD = "Deixar Orders usar a sua conta?";
const mail = (over: Parameters<typeof fakeOwnAccount>[1] = {}) => fakeOwnAccount("mail", over);
const connected = (over: Parameters<typeof fakeOwnAccount>[1] = {}) =>
  mail({
    state: "connected",
    form: {
      over: "c-1",
      fields: [fakeAccountField("password", { label: "Password", kept: { item: null, vault: false, by: null } })],
    },
    connectedBy: { id: "u-walter", name: "Walter Neto" },
    ...over,
  });

describe("before the app's page opens", () => {
  test("the card asks first, and nothing of the app runs until it is answered", async () => {
    const { calls } = await openPage([mail()]);
    expect(main().getByText(CARD)).toBeTruthy();
    expect(main().getByText(/api\.example\.com/)).toBeTruthy();
    expect(main().getByText("Só no que você faz com o app, na página dele ou por um agente.")).toBeTruthy();
    expect(frame()).toBeNull();
    // Nothing of it was read by its page yet.
    expect(calls("opened")).toEqual([]);
  });

  test("allowed, the account is connected in the product's dialog, for while they use it, and the page opens", async () => {
    const { calls } = await openPage([mail()]);
    await press("Permitir");
    await fillIn();
    expect(calls("connectAccount")).toMatchObject([["mail", { lends: { away: false, hosts: ["api.example.com"] } }]]);
    expect(frame()).toBeTruthy();
    expect(main().queryByRole("button", { name: "Revisar" })).toBeNull();
  });

  test("also when they are away is a choice they make, said in words", async () => {
    const { calls } = await openPage([mail()]);
    await choose("Também quando eu não estiver");
    expect(main().getByText(/Também no trabalho que o app faz sem você por perto/)).toBeTruthy();
    await press("Permitir");
    await fillIn();
    expect(calls("connectAccount")).toMatchObject([["mail", { lends: { away: true } }]]);
  });

  test("after Not now the page opens under a strip that leads back, and the card comes no more by itself", async () => {
    const { calls, router } = await openPage([mail()]);
    await press("Agora não");
    expect(calls("answerLending")).toEqual([[{ accounts: ["mail"], view: false }]]);
    expect(frame()).toBeTruthy();
    expect(main().getByText("Orders não usa a sua conta mail. Parte desta página fica vazia.")).toBeTruthy();
    // On the next visit too.
    await act(async () => void (await router.navigate({ to: `/org/${ORG_ID}/apps` as never })));
    await settle(4);
    await act(async () => void (await router.navigate({ to: `/org/${ORG_ID}${PAGE}/` as never })));
    await settle(8);
    expect(screen().queryByText(CARD)).toBeNull();
    await press("Revisar");
    expect(dialog().getByText(CARD)).toBeTruthy();
    expect(frame()).toBeTruthy();
    await press("Permitir", dialog());
    await fillIn();
    expect(calls("connectAccount")).toHaveLength(1);
    expect(screen().queryByRole("button", { name: "Revisar" })).toBeNull();
  });

  test("of several, the ticked ones are connected one after another, and the one left out is a no", async () => {
    const { calls } = await openPage([mail(), fakeOwnAccount("shop"), fakeOwnAccount("books")]);
    expect(main().getByText("Deixar Orders usar as suas contas?")).toBeTruthy();
    const boxes = main().getAllByRole("checkbox") as HTMLElement[];
    expect(boxes.map((box) => box.getAttribute("aria-checked"))).toEqual(["true", "true", "true"]);
    await act(async () => fireEvent.click(main().getByRole("checkbox", { name: "shop" })));
    await press("Permitir");
    await fillIn();
    await fillIn();
    expect(calls("connectAccount").map(([account]) => account)).toEqual(["mail", "books"]);
    expect(calls("answerLending")).toEqual([[{ accounts: ["shop"], view: false }]]);
    expect(frame()).toBeTruthy();
  });

  test("its dialog closed, the card stands with what they had chosen", async () => {
    const { calls } = await openPage([mail()]);
    await choose("Também quando eu não estiver");
    await press("Permitir");
    await press("Cancelar", dialog());
    expect(main().getByText(CARD)).toBeTruthy();
    expect(main().getByRole("combobox", { name: /^Quando / }).textContent).toContain("Também quando eu não estiver");
    expect(calls("answerLending")).toEqual([]);
  });

  test("the workspace's own account is asked of nobody", async () => {
    await openPage([fakeAppAccount("shop")]);
    expect(frame()).toBeTruthy();
    expect(main().queryByRole("button", { name: "Revisar" })).toBeNull();
    expect(main().queryByRole("link", { name: "O que ele tem de você" })).toBeNull();
  });
});

describe("over the app's page", () => {
  test("a new address is agreed to in place, with nothing filled in again", async () => {
    const { calls } = await openPage([connected({ own: { newHosts: ["files.example.com"] } })]);
    expect(frame()).toBeTruthy();
    await press("Revisar");
    expect(dialog().getByText(/em um novo endereço também: files\.example\.com/)).toBeTruthy();
    await press("Permitir", dialog());
    expect(calls("lendAccount")).toEqual([["mail", { away: false, over: "c-1" }]]);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(screen().queryByRole("button", { name: "Revisar" })).toBeNull();
  });

  describe("a later Version whose code reads more of the account", () => {
    const user = fakeAccountField("user", {
      ...{ label: "User", kind: "plain", readable: true, kept: { item: null, vault: false, by: null } },
    });
    const more = () => connected({ own: { newFields: ["user"] }, form: { over: "c-1", fields: [user] } });
    const said = /Ele pede para ler “User” também/;

    test("is agreed to in place, for the fields it was said to read", async () => {
      const { api, calls } = await openPage([more()]);
      const lent: unknown[] = [];
      const { lendAccount } = api.workspaceApps;
      api.workspaceApps.lendAccount = (...args) => {
        lent.push(args[3]);
        return lendAccount(...args);
      };
      expect(main().getByText(/pede para ler mais da sua conta mail/)).toBeTruthy();
      await press("Revisar");
      expect(dialog().getByText(said)).toBeTruthy();
      await press("Permitir", dialog());
      expect(lent).toEqual([{ away: false, hosts: ["api.example.com"], fields: ["user"], over: "c-1" }]);
      expect(calls("takeBackAccount")).toEqual([]);
      expect(screen().queryByRole("button", { name: "Revisar" })).toBeNull();
    });

    test("can be left as it is, or answered by taking the account back", async () => {
      const { calls } = await openPage([more()]);
      await press("Revisar");
      await press("Agora não", dialog());
      expect(screen().queryByRole("dialog")).toBeNull();
      expect(calls("lendAccount")).toEqual([]);
      await press("Revisar");
      await press("Retirar: mail", dialog());
      await press("Manter", dialog());
      // Nothing was taken: the question stands.
      expect(dialog().getByText(said)).toBeTruthy();
      await press("Retirar: mail", dialog());
      await press("Retirar", dialog());
      expect(calls("takeBackAccount")).toEqual([["mail"]]);
      expect(screen().queryByRole("dialog")).toBeNull();
    });
  });

  test("what couldn't be read says so, and is read again on asking", async () => {
    const { api } = await openPage([mail()], { access: { answered: ["mail"] } });
    const { accounts } = api.workspaceApps;
    api.workspaceApps.accounts = () => Promise.reject(new Error("away"));
    await press("Revisar");
    expect(dialog().queryByRole("button", { name: "Permitir" })).toBeNull();
    api.workspaceApps.accounts = accounts;
    await press("Tentar de novo", dialog());
    expect(dialog().getByRole("button", { name: "Permitir" })).toBeTruthy();
  });

  test("the page's own button asks for the account it names, and only on the person's press", async () => {
    await openPage([mail(), fakeOwnAccount("shop")], { access: { answered: ["mail", "shop"] } });
    await pageSays({ type: "connect", account: "mail" }, false);
    expect(screen().queryByRole("dialog")).toBeNull();
    await pageSays({ type: "connect", account: "mail" });
    expect(dialog().getByText(CARD)).toBeTruthy();
    await press("Agora não", dialog());
    await pageSays({ type: "review", what: "shop" });
    expect(dialog().getByText("shop")).toBeTruthy();
    expect(dialog().queryByText("mail")).toBeNull();
    await press("Agora não", dialog());
    await pageSays({ type: "review", what: "nothing" });
    expect(screen().queryByRole("dialog")).toBeNull();
  });
});

describe("in the person's settings", () => {
  const LIST = "/settings/lent";
  const ONE = "/settings/lent/orders";
  const row = (name: string) => main().getByRole("button", { name: new RegExp(name) });
  const several = () => ({
    workspaceAppList: {
      on: true,
      ask: null,
      apps: [
        fakeAppEntry("orders", { name: "Orders" }),
        fakeAppEntry("stock", { name: "Estoque", muted: true }),
        fakeAppEntry("agenda", { name: "Água e luz" }),
      ],
    },
  });

  test("each app says what it holds, found by its name and by what the filters leave", async () => {
    const { router } = await open(LIST, [connected({ state: "needs_reconnect" })], { more: several() });
    expect(within(row("Orders")).getByText("Usa a sua conta mail")).toBeTruthy();
    expect(within(row("Orders")).getByText("Uma conta precisa reconectar")).toBeTruthy();
    expect(within(row("Estoque")).getByText("Não tem nada de você")).toBeTruthy();
    const names = () => ["Orders", "Estoque", "Água e luz"].filter((name) => main().queryByText(name));
    await press("Com algo de você");
    expect(names()).toEqual(["Orders"]);
    await press("Silenciado");
    expect(main().getByText("Nenhum app aqui. Desligue um filtro para ver os outros.")).toBeTruthy();
    await press("Com algo de você");
    expect(names()).toEqual(["Estoque"]);
    await press("Silenciado");
    await act(async () => fireEvent.change(main().getByRole("searchbox"), { target: { value: "agua" } }));
    expect(names()).toEqual(["Água e luz"]);
    await act(async () => fireEvent.click(row("Água e luz")));
    await settle(6);
    expect(router.history.location.pathname).toBe(`/org/${ORG_ID}/settings/lent/agenda`);
  });

  test("one is taken back once the person reads what stops, and it says so from then on", async () => {
    const { calls } = await open(ONE, [connected()]);
    expect(main().getByText(/Enquanto eu uso/)).toBeTruthy();
    await press("Retirar: mail");
    expect(dialog().getByText(/para de usar a conta agora/)).toBeTruthy();
    await press("Manter", dialog());
    expect(calls("takeBackAccount")).toEqual([]);
    await press("Retirar: mail");
    await press("Retirar", dialog());
    expect(calls("takeBackAccount")).toEqual([["mail"]]);
    expect(main().getByText(/^Você retirou agora/)).toBeTruthy();
    expect(main().queryByRole("button", { name: /mail/ })).toBeNull();
  });

  test("the level is changed on the same card, with today's choice set", async () => {
    const { calls } = await open(ONE, [connected({ own: { away: true } })]);
    await press("Mudar: mail");
    expect(dialog().getByRole("combobox").textContent).toContain("Também quando eu não estiver");
    expect((dialog().getByRole("button", { name: "Permitir" }) as HTMLButtonElement).disabled).toBe(true);
    await choose("Enquanto eu uso", dialog());
    await press("Permitir", dialog());
    expect(calls("lendAccount")).toEqual([["mail", { away: false, over: "c-1" }]]);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(main().getByText(/Enquanto eu uso/)).toBeTruthy();
  });

  test("one that stopped is connected again there", async () => {
    const { calls } = await open(ONE, [connected({ state: "needs_reconnect" })]);
    await press("Reconectar: mail");
    await press("Reconectar", dialog());
    // At the level it was lent at.
    expect(calls("connectAccount")).toMatchObject([["mail", { over: "c-1", lends: { away: false } }]]);
  });

  test("the app is muted there", async () => {
    const { calls, state } = await open(ONE, []);
    expect(main().getByText("Este app não pede nada seu.")).toBeTruthy();
    const mute = () => main().getByRole("switch", { name: "Silenciar" });
    await act(async () => fireEvent.click(mute()));
    await settle(4);
    expect(
      state.calls.filter(({ method }) => method === "workspaceApps.mute").map(({ args }) => args.slice(1)),
    ).toEqual([["app-orders", true]]);
    expect(mute().getAttribute("aria-checked")).toBe("true");
    expect(calls("takeBackAccount")).toEqual([]);
  });

  test("the app's own page leads there, and an app that isn't open to them has no page", async () => {
    const { router } = await openPage([connected()]);
    await act(async () => fireEvent.click(main().getByRole("link", { name: "O que ele tem de você" })));
    await settle(8);
    expect(router.history.location.pathname).toBe(`/org/${ORG_ID}${ONE}`);
    cleanup();
    await open("/settings/lent/other", []);
    expect(main().queryByRole("switch")).toBeNull();
  });

  test("where the server runs no apps there is no such tab", async () => {
    const off = { workspaceAppList: { on: false, ask: null, apps: [] }, openedApps: [] };
    await open("/settings/account", [], { more: off });
    expect(screen().queryByRole("tab", { name: "Apps do workspace" })).toBeNull();
    cleanup();
    await open("/settings/account", []);
    expect(screen().getByRole("tab", { name: "Apps do workspace" })).toBeTruthy();
  });
});

describe("many accounts of their own, in one list that is theirs alone", () => {
  const ONE = "/settings/lent/orders";
  const LIST = `${ONE}/mailboxes`;
  const HOME = fakeAccountOfKey("home", { connectedAs: "ana@home.example.com" });
  const WORK = fakeAccountOfKey("work", { connectedAs: "ana@work.example.com" });
  const mailboxes = (keys = [HOME, WORK], over: Parameters<typeof fakeOwnAccounts>[2] = {}) => ({
    access: fakeOwnAccounts("mailboxes", keys, { state: keys.length > 0 ? "connected" : "not_connected", ...over }),
  });
  const rows = () => ["ana@home.example.com", "ana@work.example.com"].filter((name) => main().queryByText(name));

  test("one is taken back without the rest, and with the last the app has none", async () => {
    const { calls } = await open(ONE, [], mailboxes());
    expect(main().getByText(/2 conectadas/)).toBeTruthy();
    await act(async () => fireEvent.click(main().getByRole("link", { name: "Ver todas: mailboxes" })));
    await settle(8);
    expect(rows()).toHaveLength(2);
    expect(calls("accountKeys")).toEqual([["mailboxes", { search: undefined, after: undefined, own: true }]]);
    await press("Retirar: ana@home.example.com");
    expect(dialog().getByText("Retirar ana@home.example.com de Orders?")).toBeTruthy();
    await press("Retirar", dialog());
    expect(calls("takeBackAccount")).toEqual([["mailboxes", "home"]]);
    expect(rows()).toEqual(["ana@work.example.com"]);
    await press("Retirar: ana@work.example.com");
    await press("Retirar", dialog());
    expect(rows()).toEqual([]);
    expect(main().getByText("Não conectada")).toBeTruthy();
  });

  test("all of them go at once from the app's page, and how they are lent is one choice for all", async () => {
    const { calls } = await open(ONE, [], mailboxes());
    await press("Mudar: mailboxes");
    await choose("Também quando eu não estiver", dialog());
    await press("Permitir", dialog());
    expect(calls("lendAccount")).toEqual([["mailboxes", { away: true, over: null }]]);
    await press("Retirar: mailboxes");
    await press("Retirar", dialog());
    expect(calls("takeBackAccount")).toEqual([["mailboxes"]]);
    expect(main().getByText(/^Você retirou agora/)).toBeTruthy();
  });

  test("one more is named and filled in there, lent as the others are", async () => {
    const { calls } = await open(LIST, [], mailboxes([HOME, WORK], { own: { away: true } }));
    await press("Adicionar uma");
    await type("Nome no app", "club");
    await fillIn();
    expect(calls("connectAccount")).toMatchObject([["mailboxes", { key: "club", over: null, lends: { away: true } }]]);
    expect(main().getByText("Client club")).toBeTruthy();
  });

  test("the one that stopped is connected again from the list the app's strip leads to", async () => {
    const broken = { ...HOME, why: "app" };
    const { calls, router } = await openPage([], mailboxes([broken, WORK], { state: "needs_reconnect" }));
    expect(main().getByText("A sua conta mailboxes precisa reconectar.")).toBeTruthy();
    await press("Revisar");
    await act(async () => fireEvent.click(dialog().getByRole("link", { name: "Ver todas: mailboxes" })));
    await settle(8);
    expect(router.history.location.pathname).toBe(`/org/${ORG_ID}/settings/lent/app-orders/mailboxes`);
    await press("Reconectar: ana@home.example.com");
    await press("Reconectar", dialog());
    expect(calls("accountKey")).toContainEqual(["mailboxes", "home", "own"]);
    expect(calls("connectAccount")).toMatchObject([["mailboxes", { key: "home", over: "over home", lends: {} }]]);
  });

  test("the first one is asked for by its name on the app's card", async () => {
    const { calls } = await openPage([], mailboxes([]));
    await press("Permitir");
    await type("Nome no app", "home");
    await fillIn();
    expect(calls("connectAccount")).toMatchObject([["mailboxes", { key: "home", lends: { away: false } }]]);
    expect(frame()).toBeTruthy();
  });

  test("whoever looks after the app is told that each person has their own, and no more", async () => {
    const managed = { appTools: [fakeAppTools()], appVersions: [fakeAppVersions()] };
    await open("/app-manage/orders", [], { ...mailboxes(), more: managed });
    expect(main().getByText(/Cada pessoa conecta a sua/)).toBeTruthy();
    expect(main().queryByText(/conectadas/)).toBeNull();
    cleanup();
    const { calls } = await open("/app-manage/orders/accounts/mailboxes", [], { ...mailboxes(), more: managed });
    expect(rows()).toEqual([]);
    expect(calls("accountKeys")).toEqual([]);
  });
});

describe("what they can see of the workspace, read in their name", () => {
  const ASKS = "Deixar Orders ler em seu nome?";
  const asking = { access: { mine: fakeAppView() } };
  const SEES = "O que você pode ver";
  const PRIVATE =
    /Quem usa o app pode ver o que ele mostrar a partir daí\. Quem gerencia apps pode baixar os dados dele/;

  test("the card says what others may come to see before it is let, and starts at the least of it", async () => {
    const { calls } = await openPage([], asking);
    expect(main().getByText(ASKS)).toBeTruthy();
    expect(main().getByText(/Finding old orders/)).toBeTruthy();
    expect(main().getByText(PRIVATE)).toBeTruthy();
    expect(main().getByText(/menos as suas conversas diretas/)).toBeTruthy();
    expect(frame()).toBeNull();
    await press("Permitir");
    expect(calls("lendView")).toEqual([[{ away: false, history: false }]]);
    expect(frame()).toBeTruthy();
    expect(main().queryByRole("button", { name: "Revisar" })).toBeNull();
  });

  test("also while away, and what was there before, are each their own choice", async () => {
    const { calls } = await openPage([], asking);
    await choose("Também quando eu não estiver");
    await pick(/^Desde quando/, "Com o histórico");
    await press("Permitir");
    expect(calls("lendView")).toEqual([[{ away: true, history: true }]]);
  });

  test("beside an account it has its own box, and left out it is a no", async () => {
    const { calls } = await openPage([mail()], asking);
    expect(main().getByText("O que Orders pede a você")).toBeTruthy();
    await act(async () => fireEvent.click(main().getByRole("checkbox", { name: SEES })));
    await press("Permitir");
    await fillIn();
    expect(calls("lendView")).toEqual([]);
    expect(calls("connectAccount")).toHaveLength(1);
    expect(calls("answerLending")).toEqual([[{ accounts: [], view: true }]]);
    expect(main().getByText(/não lê nada do workspace em seu nome/)).toBeTruthy();
  });

  test("after Not now the strip leads back to it, and so does the page, by the part it couldn't read", async () => {
    const { calls } = await openPage([], asking);
    await press("Agora não");
    expect(calls("answerLending")).toEqual([[{ accounts: [], view: true }]]);
    expect(frame()).toBeTruthy();
    await press("Revisar");
    expect(dialog().getByText(ASKS)).toBeTruthy();
    await press("Agora não", dialog());
    await pageSays({ type: "review", what: "files" });
    expect(dialog().getByText(ASKS)).toBeTruthy();
    await press("Permitir", dialog());
    expect(calls("lendView")).toEqual([[{ away: false, history: false }]]);
    expect(main().queryByRole("button", { name: "Revisar" })).toBeNull();
  });

  const ONE = "/settings/lent/orders";
  const reads = () => within(main().getByRole("region", { name: "O que ele leu em seu nome" }));

  test("in their settings it is changed, and taken back once they read what stops", async () => {
    const { calls } = await open(ONE, [], { access: { mine: fakeLentView({ away: true }) } });
    await press(`Mudar: ${SEES}`);
    expect(dialog().getByRole("combobox", { name: /^Quando / }).textContent).toContain("Também quando eu não estiver");
    expect((dialog().getByRole("button", { name: "Permitir" }) as HTMLButtonElement).disabled).toBe(true);
    await choose("Enquanto eu uso", dialog());
    await press("Permitir", dialog());
    expect(calls("lendView")).toEqual([[{ away: false, history: false }]]);
    await press(`Retirar: ${SEES}`);
    expect(dialog().getByText(/Ele para de ler na hora/)).toBeTruthy();
    expect(calls("takeBackView")).toEqual([]);
    await press("Retirar", dialog());
    expect(calls("takeBackView")).toHaveLength(1);
    expect(main().getByText(/^Você retirou agora/)).toBeTruthy();
    expect(main().queryByRole("button", { name: `Retirar: ${SEES}` })).toBeNull();
  });

  test("what was read is listed by place, how much and what for; one while they were away opens its facts", async () => {
    const inMyName = [
      fakeViewRead(),
      fakeViewRead({ channel: { id: "c-x", name: null }, away: { by: "schedule", name: "digest", ended: "failed" } }),
      fakeViewRead({ kind: "files", channel: null, items: 1200 }),
    ];
    const { calls } = await open(ONE, [], { access: { mine: fakeLentView(), inMyName } });
    const order = () =>
      reads()
        .getAllByText(/^(#sales|Um canal do qual você saiu|Arquivos)$/)
        .filter((title) => !title.closest("[aria-pressed]"));
    expect(order().map((title) => title.textContent)).toEqual(["#sales", "Um canal do qual você saiu", "Arquivos"]);
    expect(reads().getAllByText(/Enquanto você usava/)).toHaveLength(2);
    expect(reads().getByText(/Itens: 1\.200\. Leituras: 3\./)).toBeTruthy();
    expect(reads().getByText(/Sem você por perto: .*digest/)).toBeTruthy();
    await press(/^Um canal do qual você saiu/, reads());
    expect(dialog().getByText("Como terminou").nextElementSibling?.textContent).toBe("Falhou");
    await press("Fechar", dialog());
    await press("Arquivos", reads());
    expect(calls("viewReads").at(-1)).toMatchObject([{ kind: "files" }]);
    expect(order().map((title) => title.textContent)).toEqual(["Arquivos"]);
  });

  test("one that is closed to them since still shows what it read, and nothing to open", async () => {
    await open(ONE, [], { access: { closed: true, inMyName: [fakeViewRead()] } });
    expect(main().getByText("Este app não está mais aberto para você.")).toBeTruthy();
    expect(reads().getByText("#sales")).toBeTruthy();
    expect(main().queryByRole("link", { name: "Abrir app" })).toBeNull();
    expect(main().queryByRole("switch")).toBeNull();
  });
});
