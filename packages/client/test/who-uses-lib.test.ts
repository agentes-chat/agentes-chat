import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { AccountReleaseResult, Agent, AgentSetupResult, AiHubAccount, AiHubKey } from "../src/api/types";
import {
  agentAi,
  type WhoInput,
  type WhoStart,
  whoAll,
  whoChanges,
  whoLine,
  whoRows,
  whoSetAll,
  whoSetup,
} from "../src/lib/who-uses";

const t = ((key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key)) as TFunction;
const agent = (id: string, over: Partial<Agent> = {}) => ({ id, name: id, model: "auto", ...over }) as Agent;
const takes = (id: string): AgentSetupResult => ({ agentId: id, status: "applied" });
const moves = (id: string): AccountReleaseResult => ({ agentId: id, status: "moved", to: { kind: "api" } });

/** Ana is on it, Bia and Caio can take it (Bia has no AI), Davi works on another computer. */
const input = (over: Partial<WhoInput> = {}): WhoInput => ({
  agents: ["davi", "bia", "caio", "ana"].map((id) => agent(id)),
  on: new Set(["ana"]),
  into: new Map([
    ["bia", takes("bia")],
    ["caio", takes("caio")],
    ["davi", { agentId: "davi", status: "skipped", reason: "other_computer", params: { computer: "Mac" } }],
  ]),
  out: new Map([["ana", moves("ana")]]),
  releases: true,
  start: "none",
  idle: new Set(["bia"]),
  picked: null,
  ...over,
});
const checked = (over: Partial<WhoInput>) =>
  whoRows(input(over))
    .filter((r) => r.checked)
    .map((r) => r.agent.id);

describe("whoRows", () => {
  test("who uses it first, then who can, then who can't", () => {
    expect(whoRows(input()).map((r) => [r.agent.id, r.fixed])).toEqual([
      ["ana", false],
      ["bia", false],
      ["caio", false],
      ["davi", true],
    ]);
  });

  test("the way in decides who starts checked, never someone who can't take it", () => {
    const by = (start: WhoStart) => checked({ start });
    expect(by("none")).toEqual(["ana"]);
    expect(by("idle")).toEqual(["ana", "bia"]);
    expect(by(["caio", "davi"])).toEqual(["ana", "caio"]);
  });

  test("an agent that would keep its own account doesn't take this one", () => {
    const into = new Map([["bia", { ...takes("bia"), keeps: { account: "Pessoal" } }]]);
    expect(whoRows(input({ into })).find((r) => r.agent.id === "bia")?.fixed).toBe(true);
  });

  test("a key's agents stay on it here", () => {
    const [ana] = whoRows(input({ releases: false, out: new Map(), picked: new Set() }));
    expect(ana).toMatchObject({ on: true, checked: true, fixed: true });
  });
});

describe("Select all", () => {
  test("checks everyone it can reach, counts them, and clears them again", () => {
    const rows = whoRows(input());
    expect(whoAll(rows)).toEqual({ checked: "indeterminate", count: 1, total: 3, free: true });
    const every = whoRows(input({ picked: whoSetAll(rows, rows, true) }));
    expect(whoAll(every)).toEqual({ checked: true, count: 3, total: 3, free: true });
    expect(whoChanges(every)).toEqual({ added: ["bia", "caio"], removed: [] });
    const nobody = whoRows(input({ picked: whoSetAll(every, every, false) }));
    expect(whoAll(nobody)).toMatchObject({ checked: false, count: 0 });
    expect(whoChanges(nobody)).toEqual({ added: [], removed: ["ana"] });
  });

  test("while searching it reaches only the rows shown", () => {
    const rows = whoRows(input());
    const found = rows.filter((r) => r.agent.id === "caio");
    expect([...whoSetAll(rows, found, true)].sort()).toEqual(["ana", "caio"]);
  });
});

test("the setup of an account keeps its computer, a default key is the workspace's, and only the AI changes", () => {
  const only = { accountOnly: true as const };
  const account = { id: "acct", kind: "codex", machineId: "m1" } as AiHubAccount;
  expect(whoSetup({ account })).toEqual({ brain: "codex", model: null, machineId: "m1", account: "acct", ...only });
  const key = { id: "k1", provider: "anthropic", isDefault: true } as AiHubKey;
  expect(whoSetup({ key })).toEqual({ brain: "model", model: "auto", key: null, ...only });
  expect(whoSetup({ key: { ...key, isDefault: false } })).toMatchObject({ key: "k1", ...only });
});

test("an agent's line: uses it, where it goes, why it can't, or what it thinks with now", () => {
  const lines = (over: Partial<WhoInput>) =>
    Object.fromEntries(whoRows(input(over)).map((r) => [r.agent.id, whoLine(t, r, { now: "now" })]));
  expect(lines({})).toEqual({
    ana: "aiFlow.uses",
    bia: "now",
    caio: "now",
    davi: 'agentPage.work.brain.copy.reasons.other_computer {"computer":"Mac"}',
  });
  expect(lines({ picked: new Set() }).ana).toBe("aiHub.detail.movesApi");
  expect(lines({ out: new Map([["ana", { agentId: "ana", status: "skipped", reason: "not_allowed" }]]) }).ana).toBe(
    "aiHub.detail.cantMove",
  );
});

test("an agent's AI by name: its account, a key with its maker, or none", () => {
  const plan = agent("a", { brain: { kind: "claude_code", model: null, account: "Trabalho" } });
  expect(agentAi(t, null, plan, { idle: false })).toMatchObject({ mark: "claude", name: "Trabalho" });
  const key = { id: "k", provider: "openai", label: "Time", usedBy: [{ id: "a", name: "a" }] } as AiHubKey;
  const hub = { accounts: [], keys: [key], order: [], keyFallback: false, canManageKeys: true, canConfigure: true };
  expect(agentAi(t, hub, agent("a"), { idle: false })).toMatchObject({ mark: "openai", name: "Time", key });
  expect(agentAi(t, hub, agent("a"), { idle: true })).toEqual({
    mark: null,
    name: "aiFlow.none",
    text: "aiFlow.none",
    none: true,
  });
});
