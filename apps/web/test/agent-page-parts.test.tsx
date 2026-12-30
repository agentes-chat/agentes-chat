import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AgentOwnMcp } from "@agenteschat/client";
import { type AgentPageFacts, missingPart, toolServersOn } from "@agenteschat/i18n/agent-page";
import { ptBR } from "@agenteschat/i18n/pt-BR";
import { SETTINGS_MAP, type SettingsMapEntry } from "@agenteschat/i18n/settings-map";
import { cleanup } from "@testing-library/react";
import { leaves } from "../../../packages/i18n/src/tree";
import { ADA_ID, createFakeApi, LODI_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(cleanup);

const words = new Map(leaves(ptBR) as [string, string][]);
/** A row's title as the page writes it, a name in it any name. */
const titled = (key: string) =>
  new RegExp(
    `^${(words.get(key) ?? key)
      .split(/\{\{\s*\w+\s*\}\}/)
      .map(RegExp.escape)
      .join(".+")}$`,
  );

/** Under the same card, but in the dialog one of its rows opens. */
const DIALOGS = new Set(["agentPage.work.brain.planModel", "agentPage.work.brain.context", "newAgent.budget"]);
/** Rows in sight on a tab: no dialog's, and none that waits for something to list or to be chosen. */
const rowsOf = (tab: string) =>
  SETTINGS_MAP.filter(
    (e): e is SettingsMapEntry & { title: string } =>
      e.screen === `agent:${tab}` &&
      Boolean(e.title && e.when) &&
      !e.note &&
      [undefined, "agent.howWorks", "agentPage.ficha.with"].includes(e.card) &&
      !DIALOGS.has(e.title as string),
  );

const server = { name: "notes", type: "http" as const, on: true, keys: [], auto: [], missing: [], hidden: [] };
const view: AgentOwnMcp = { on: true, blocked: null, canAdd: true, vaultKeys: [], plan: null, servers: [server] };

const OWNER: AgentPageFacts = {
  rightHand: false,
  details: true,
  manages: true,
  decides: true,
  edits: true,
  mine: false,
  solo: false,
  audiencePicked: false,
  editorsPicked: false,
  managesAgents: true,
  configures: true,
  administers: true,
  addsApps: true,
  email: false,
  ai: true,
  held: false,
  picksComputers: true,
  watches: true,
  computer: true,
  toolServers: "none",
  calls: false,
  callsPeople: false,
  departments: false,
  usesApi: true,
};

test.each([
  ["the right hand", LODI_ID, null, { rightHand: true }],
  ["an agent on a current computer", ADA_ID, view, {}],
  ["an agent on an old one", ADA_ID, { on: false, blocked: null }, {}],
  ["an agent on none", ADA_ID, null, {}],
  ["an agent only read", ADA_ID, view, { decides: false, manages: false, edits: false }],
] as [string, string, AgentOwnMcp | null, Partial<AgentPageFacts>][])(
  "%s: the page draws exactly the rows the help gives a path to",
  async (_, id, ownMcp, more) => {
    const reads = more.decides === false;
    const target = ownMcp ? { kind: "machine" as const, machineId: "m1", name: "Studio", online: true } : null;
    const pc = { target: target ?? { kind: "none" as const }, ownMcp };
    const facts = { ...OWNER, computer: Boolean(target), toolServers: toolServersOn(pc), ...more };
    // An address of a tab the right hand hasn't opens its first one.
    for (const tab of facts.rightHand ? ["access"] : ["overview", "access"]) {
      cleanup();
      const state = withRightHand(seedState());
      if (reads) Object.assign(state.agents.find((a) => a.id === id) ?? {}, { canManage: false, canEdit: false });
      if (reads && state.me?.organizations[0]) state.me.organizations[0].role = "member";
      const api = createFakeApi(state);
      api.sandbox.computer = async () => pc;
      await renderApp(`/org/${ORG_ID}/agents/${id}?tab=${tab}`, { api });
      await settle(12);
      const drawn = [...document.querySelectorAll(".ac-setrow__title")].map((el) => el.textContent ?? "");
      const rows = rowsOf(tab);
      expect(rows.length).toBeGreaterThan(0);
      expect(
        rows.map(({ title }) => ({ tab, title, there: drawn.some((d) => titled(title).test(d)) })),
        drawn.join(" | "),
      ).toEqual(rows.map((e) => ({ tab, title: e.title, there: missingPart(e, facts) === null })));
    }
  },
);

test("the right hand's tabs are the ones the help knows it has", async () => {
  const tabs = (facts: AgentPageFacts) =>
    [...new Set(SETTINGS_MAP.map((e) => e.screen).filter((s) => s.startsWith("agent:")))]
      .filter((screen) => !missingPart({ screen }, facts))
      .map((screen) => words.get(`agentPage.tabs.${screen.slice("agent:".length)}`));
  await renderApp(`/org/${ORG_ID}/agents/${LODI_ID}`, { api: createFakeApi(withRightHand(seedState())) });
  await settle(8);
  const drawn = [...document.querySelectorAll('[role="tab"]')].map((el) => el.textContent ?? "");
  // Its first one is its settings, `right_hand` on the map.
  expect(drawn.slice(1).sort()).toEqual(tabs({ ...OWNER, rightHand: true }).sort() as string[]);
});
