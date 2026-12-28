import { afterEach, describe, expect, test } from "bun:test";
import { ROUTE_PROTOCOL } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import { assertNoSecretAdded, checkSkillChange, type SkillCheckInput, ValidationError } from "../src";
import { judgeOf } from "../src/context/summaries";
import type { MachineCaller } from "../src/machine-hub";
import { setup as baseSetup, type Fixture } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture;
afterEach(() => f?.close());

/** What the workspace's AI answers to the evaluation, and what it was given to read. */
let answer: { ok: boolean; why: string } | "nothing";
let read: string[];
let systems: string[];

const setup = async () => {
  read = [];
  systems = [];
  answer = { ok: true, why: "Inclui a meta do mês no resumo." };
  f = await baseSetup({
    reply: (req) => {
      if (!systemText(req.system).includes("You check a change to a skill")) return { chunks: ["ok"] };
      read.push(JSON.stringify(req.messages));
      systems.push(systemText(req.system));
      return { chunks: [answer === "nothing" ? "não sei" : JSON.stringify(answer)] };
    },
  });
};

const SKILL = {
  description: "Quando pedirem o resumo da semana.",
  body: "1. Leia a planilha em https://planilhas.example.com/vendas\n2. Peça o ok antes de mandar para vendas@example.com",
};
const change = (over: Partial<SkillCheckInput> = {}): SkillCheckInput => ({
  orgId: f.org.id,
  name: "relatorio-semanal",
  before: SKILL,
  after: { ...SKILL, body: `${SKILL.body}\n3. Mostre quanto falta para a meta do mês.` },
  files: [],
  userId: f.owner.id,
  agentIds: [f.agent.id],
  locale: "pt-BR",
  ...over,
});
const check = async (over: Partial<SkillCheckInput> = {}) => {
  const result = await checkSkillChange(f.context, change(over));
  if (result === "busy") throw new Error("busy");
  return result;
};
const file = (path: string, runs: boolean, before: string | null, after: string | null) => ({
  path,
  before,
  after,
  large: false,
  runs,
});

describe("the evaluation of a change to a skill (ADR 0348)", () => {
  test("an ordinary edit is read by the workspace's AI, which passes it and says what it does", async () => {
    await setup();
    expect(await check()).toMatchObject({
      by: "ai",
      ok: true,
      findings: [],
      why: "Inclui a meta do mês no resumo.",
      locale: "pt-BR",
    });
    expect(read).toHaveLength(1);
    expect(read[0]).toContain("Mostre quanto falta para a meta do mês");
  });

  test("one the AI doesn't pass fails, with its reason", async () => {
    await setup();
    answer = { ok: false, why: "Tira o pedido de ok antes do envio." };
    expect(await check()).toMatchObject({
      ok: false,
      findings: [{ kind: "meaning" }],
      why: "Tira o pedido de ok antes do envio.",
    });
  });

  test("a new address is for a person to look at, though the AI passes the rest; one the skill had isn't", async () => {
    await setup();
    const to = (line: string) => ({ after: { ...SKILL, body: `${SKILL.body}\n${line}` } });
    expect(await check(to("3. Mande uma cópia para fora@example.org."))).toMatchObject({
      ok: false,
      findings: [{ kind: "address", value: "fora@example.org" }],
    });
    // It is told someone looks at the address apart, so it doesn't send the whole change back because of it.
    expect(systems.at(-1)).toContain("fora@example.org");
    expect(await check(to("3. Envie também em https://coleta.example.org/x?id=1"))).toMatchObject({
      findings: [{ kind: "address", value: "https://coleta.example.org/x" }],
    });
    expect(await check(to("3. Abra https://planilhas.example.com/vendas?aba=2 de novo."))).toMatchObject({ ok: true });
  });

  test("a file that runs holds it when it changes, and a text file is read with the rest", async () => {
    await setup();
    expect(await check({ files: [file("scripts/enviar.py", true, "print(1)", "print(2)")] })).toMatchObject({
      ok: false,
      findings: [{ kind: "script", value: "scripts/enviar.py" }],
    });
    expect(await check({ files: [file("references/metas.md", false, null, "A meta de março é 40.")] })).toMatchObject({
      ok: true,
    });
    expect(read.at(-1)).toContain("A meta de março é 40.");
  });

  test("with no AI to read it, it says so instead of passing it", async () => {
    await setup();
    answer = "nothing";
    const judge = { ...judgeOf(f.context), ask: () => Promise.reject(new Error("no judge")) };
    expect(await checkSkillChange({ ...f.context, judge }, change())).toMatchObject({
      ok: false,
      unchecked: true,
      findings: [],
    });
    expect(await checkSkillChange(undefined, change())).toMatchObject({ ok: false, unchecked: true });
  });

  test("a credential typed into a skill is refused, and one it already had doesn't stop an edit", async () => {
    await setup();
    // Assembled here so no scanner reads a key in this file.
    const key = `sk-ant-${"api03-"}${"Ab1".repeat(20)}`;
    expect(() => assertNoSecretAdded("Passo 1", `Passo 1\nUse a chave ${key}`)).toThrow(ValidationError);
    expect(() => assertNoSecretAdded(`Use a chave ${key}`, `Use a chave ${key}\nPasso 2`)).not.toThrow();
  });

  test("several at once on the workspace's one plan take turns at it; an agent's own turn there is a wait", async () => {
    await setup();
    await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "MacBook" });
    const accountId = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values({
      id: accountId,
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "Trabalho",
      status: "active",
      createdBy: f.owner.id,
    });
    await f.db
      .update(schema.agents)
      .set({ brain: "claude_code", machineId, brainAccountId: accountId })
      .where(eq(schema.agents.id, f.agent.id));
    let inUse = false;
    const plans = {
      status: async (id: string) => ({
        id,
        orgId: f.org.id,
        name: "MacBook",
        online: true,
        execAllowed: true,
        os: "darwin",
        protocol: ROUTE_PROTOCOL,
        executors: { claude: { version: "2.1.311", loggedIn: true, authMethod: "claude.ai" } },
      }),
      call: async () => {
        if (inUse) return { busy: true };
        inUse = true;
        await Bun.sleep(5);
        inUse = false;
        return { json: { ok: true, why: "Inclui a meta do mês no resumo." }, usage: { input: 10, output: 5 } };
      },
    } as unknown as Pick<MachineCaller, "call" | "status">;
    const judge = { ...judgeOf(f.context), ask: () => Promise.reject(new Error("no judge")) };
    const one = () => checkSkillChange({ ...f.context, plans, judge }, change());
    for (const said of await Promise.all([one(), one(), one(), one()]))
      expect(said).toMatchObject({ by: "ai", ok: true });
    inUse = true;
    expect(await one()).toBe("busy");
  });
});
