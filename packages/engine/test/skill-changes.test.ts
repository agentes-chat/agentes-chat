import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  approveSkillChange,
  ConflictError,
  changeSkillAccess,
  deleteSkill,
  getSkill,
  getSkillChange,
  getSkillVersion,
  openSkillChanges,
  refuseSkillChange,
  removeMember,
  reopenSkillChange,
  restoreSkillVersion,
  SKILL_CHECK_JOB,
  type SkillLevel,
  type SkillSaved,
  saveSkill,
  saveSkillText,
  settleSkillChange,
  skillHistory,
  type ToolContext,
  undoSkillUpdate,
  waitingSkillChanges,
  withdrawSkillChange,
} from "../src";
import { changeSkillScope } from "../src/skill-scope";
import { addMember, setup as baseSetup, type Fixture } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const DESCRIPTION = "Quando pedirem o resumo da semana.";
const BODY = ["1. Leia a planilha de vendas.", "2. Compare com a semana passada.", "3. Liste os pedidos parados."].join(
  "\n",
);
/** What the workspace's AI answers to the evaluation of a change. */
let verdict: { ok: boolean; why: string };

const deps = () => ({ db: f.db, blobs: f.artifactDeps.blobs, pubsub: f.pubsub, context: f.context });
const read = (userId: string, id: string) => getSkill(f.db, userId, f.org.id, id);
const save = (userId: string, id: string, body: string, version = 1, words?: string): Promise<SkillSaved> =>
  saveSkillText(deps(), userId, f.org.id, id, { description: DESCRIPTION, body, version, ...(words ? { words } : {}) });
/** What a person was told about skills, and whether it still asks something of them. */
const notices = async (userId: string) =>
  (
    await f.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, userId), eq(schema.notifications.kind, "skill_update")))
      .orderBy(schema.notifications.createdAt)
  ).map((n) => ({ reason: n.latest.reason, resolved: n.doneAt !== null }));

/** Marina answers for a team skill; Rafa has the level given. */
async function marinasSkill(rafaMay: SkillLevel) {
  verdict = { ok: true, why: "Mostra a meta do mês." };
  f = await baseSetup({
    reply: (req) =>
      systemText(req.system).includes("You check a change to a skill")
        ? { chunks: [JSON.stringify(verdict)] }
        : { chunks: ["ok"] },
  });
  const marina = await addMember(f.db, f.org.id, "admin", "marina");
  const rafa = await addMember(f.db, f.org.id, "member", "rafa");
  const skill = await saveSkill(deps(), marina.id, f.org.id, {
    name: "relatorio-semanal",
    description: DESCRIPTION,
    body: BODY,
    metadata: {},
    source: "manual",
    files: [{ path: "references/metas.md", data: new TextEncoder().encode("Março: 40") }],
  });
  const rafaOn = { userIds: [rafa.id], roleIds: [] };
  await changeSkillAccess(f.db, marina.id, f.org.id, skill.id, {
    everyone: "use",
    ...(rafaMay === "edit" ? { editors: rafaOn } : rafaMay === "suggest" ? { suggesters: rafaOn } : {}),
  });
  return { marina, rafa, skill };
}

describe("a change to a team skill by someone who doesn't answer for it (ADR 0348)", () => {
  test("who edits: it is live once it passes, with its files kept, and the person responsible hears it", async () => {
    const { marina, rafa, skill } = await marinasSkill("edit");
    const saved = await save(rafa.id, skill.id, `${BODY}\n4. Mostre a meta do mês.`, 1, "mostrar a meta");
    expect(saved).toMatchObject({ version: 2, change: null });
    expect(saved.body).toContain("Mostre a meta");
    expect(saved.files.map((x) => x.path)).toEqual(["references/metas.md"]);
    expect(await notices(marina.id)).toEqual([{ reason: "live", resolved: false }]);
    const [line] = await skillHistory(f.db, saved, f.org.id);
    expect(line).toMatchObject({
      by: { type: "person", id: rafa.id },
      version: 2,
      words: "mostrar a meta",
      why: "Mostra a meta do mês.",
      approvedByUserId: null,
      undoable: true,
    });
  });

  test("the person responsible changes it at once, with nobody checking", async () => {
    const { marina, skill } = await marinasSkill("use");
    verdict = { ok: false, why: "nope" };
    expect(await save(marina.id, skill.id, "Outro método.")).toMatchObject({
      version: 2,
      body: "Outro método.",
      change: null,
    });
  });

  test("one the evaluation holds waits: the person responsible reads it, edits it and lets it in", async () => {
    const { marina, rafa, skill } = await marinasSkill("edit");
    verdict = { ok: false, why: "Tira a lista de pedidos parados." };
    const saved = await save(rafa.id, skill.id, BODY.split("\n").slice(0, 2).join("\n"));
    expect(saved.version).toBe(1);
    expect(saved.change).toMatchObject({ status: "waiting", hold: "found", mine: true, mayDecide: false });
    const id = saved.change?.id as string;
    expect(await notices(marina.id)).toEqual([{ reason: "change", resolved: false }]);

    const detail = await getSkillChange(deps(), marina.id, f.org.id, id);
    expect(detail).toMatchObject({
      mayDecide: true,
      conflict: false,
      check: { why: "Tira a lista de pedidos parados." },
      before: { body: BODY },
    });
    const { skill: now } = await approveSkillChange(deps(), marina.id, f.org.id, id, {
      description: DESCRIPTION,
      body: `${detail.after.body}\n3. Liste os parados há 3 dias.`,
      version: 1,
    });
    expect([now.version, now.body.split("\n").length]).toEqual([2, 3]);
    expect(await notices(marina.id)).toEqual([{ reason: "change", resolved: true }]);
    expect(await notices(rafa.id)).toEqual([{ reason: "approved", resolved: false }]);
    expect((await skillHistory(f.db, await read(marina.id, skill.id), f.org.id))[0]).toMatchObject({
      by: { id: rafa.id },
      approvedByUserId: marina.id,
    });

    // Undone, the choice is back: it waits for her again.
    await undoSkillUpdate(deps(), marina.id, f.org.id, skill.id);
    expect((await notices(marina.id)).filter((n) => !n.resolved)).toEqual([{ reason: "change", resolved: false }]);
    expect((await read(marina.id, skill.id)).body).toBe(BODY);
    expect((await openSkillChanges(f.db, marina.id, f.org.id, skill.id))[0]).toMatchObject({
      id,
      status: "waiting",
      mayDecide: true,
    });
  });

  test("who suggests always waits, and a new one takes the place of theirs; who only uses it is refused", async () => {
    const { marina, rafa, skill } = await marinasSkill("suggest");
    const first = await save(rafa.id, skill.id, `${BODY}\n4. Um.`);
    expect(first.change).toMatchObject({ status: "waiting", hold: "suggested" });
    const second = await save(rafa.id, skill.id, `${BODY}\n4. Dois.`);
    const open = await openSkillChanges(f.db, marina.id, f.org.id, skill.id);
    expect(open.map((c) => c.id)).toEqual([second.change?.id as string]);
    // Its evaluation comes later, for who decides to read beside it.
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, SKILL_CHECK_JOB));
    expect(jobs).toHaveLength(2);
    await settleSkillChange(deps(), f.org.id, second.change?.id as string);
    expect(await getSkillChange(deps(), marina.id, f.org.id, second.change?.id as string)).toMatchObject({
      status: "waiting",
      check: { ok: true, by: "ai" },
    });
    const luz = await addMember(f.db, f.org.id, "member", "luz");
    await expect(save(luz.id, skill.id, "x")).rejects.toMatchObject({ code: "skill.not_suggester" });
  });

  test("nobody lets their own change in, whatever they manage", async () => {
    const { skill } = await marinasSkill("use");
    verdict = { ok: false, why: "Muda para onde vai." };
    const saved = await save(f.owner.id, skill.id, "Outro.");
    expect(saved.change).toMatchObject({ status: "waiting", mayDecide: false });
    await expect(approveSkillChange(deps(), f.owner.id, f.org.id, saved.change?.id as string)).rejects.toMatchObject({
      code: "skill.own_change",
    });
  });

  test("refused with a word, and back again; its author takes back their own", async () => {
    const { marina, rafa, skill } = await marinasSkill("suggest");
    const id = (await save(rafa.id, skill.id, `${BODY}\n4. Um.`)).change?.id as string;
    await expect(refuseSkillChange(deps(), rafa.id, f.org.id, id)).rejects.toMatchObject({ code: "skill.not_decider" });
    expect(await refuseSkillChange(deps(), marina.id, f.org.id, id, "Já fazemos isso no passo 2.")).toMatchObject({
      status: "refused",
      note: "Já fazemos isso no passo 2.",
    });
    expect(await notices(rafa.id)).toEqual([{ reason: "refused", resolved: false }]);
    await expect(approveSkillChange(deps(), marina.id, f.org.id, id)).rejects.toMatchObject({
      code: "skill.change_decided",
    });
    expect(await reopenSkillChange(deps(), marina.id, f.org.id, id)).toMatchObject({ status: "waiting", note: null });
    expect(await withdrawSkillChange(deps(), rafa.id, f.org.id, id)).toMatchObject({ status: "withdrawn" });
  });

  test("the skill moved meanwhile: other lines are joined, the same ones are for who decides", async () => {
    const { marina, rafa, skill } = await marinasSkill("suggest");
    const id = (await save(rafa.id, skill.id, BODY.replace("3. Liste os pedidos parados.", "3. Liste os atrasados.")))
      .change?.id as string;
    await save(marina.id, skill.id, BODY.replace("planilha de vendas", "planilha Vendas 2026"));
    const joined = await approveSkillChange(deps(), marina.id, f.org.id, id);
    expect(joined.skill.body).toBe(
      ["1. Leia a planilha Vendas 2026.", "2. Compare com a semana passada.", "3. Liste os atrasados."].join("\n"),
    );

    const again = (await save(rafa.id, skill.id, joined.skill.body.replace("atrasados", "vencidos"), 3)).change
      ?.id as string;
    await save(marina.id, skill.id, joined.skill.body.replace("atrasados", "urgentes"), 3);
    expect(await getSkillChange(deps(), marina.id, f.org.id, again)).toMatchObject({ conflict: true });
    await expect(approveSkillChange(deps(), marina.id, f.org.id, again)).rejects.toBeInstanceOf(ConflictError);
    const text = joined.skill.body.replace("atrasados", "urgentes e vencidos");
    const edited = { description: DESCRIPTION, body: text, version: 4 };
    expect((await approveSkillChange(deps(), marina.id, f.org.id, again, edited)).skill.body).toBe(text);
  });

  test("new files wait with it, out of the skill until it is let in, and a script always waits", async () => {
    const { marina, rafa, skill } = await marinasSkill("edit");
    const file = (path: string, text: string) => ({ path, data: new TextEncoder().encode(text) });
    const saved = (await saveSkill(deps(), rafa.id, f.org.id, {
      name: skill.name,
      description: DESCRIPTION,
      body: BODY,
      metadata: {},
      source: "upload",
      files: [file("references/metas.md", "Abril: 50"), file("scripts/somar.py", "print(1)")],
    })) as SkillSaved;
    expect(saved.change).toMatchObject({
      status: "waiting",
      hold: "found",
      check: { findings: [{ kind: "script", value: "scripts/somar.py" }] },
    });
    expect((await read(rafa.id, skill.id)).files.map((x) => x.path)).toEqual(["references/metas.md"]);
    const id = saved.change?.id as string;
    expect((await getSkillChange(deps(), marina.id, f.org.id, id)).files).toMatchObject([
      { path: "references/metas.md", before: "Março: 40", after: "Abril: 50", runs: false },
      { path: "scripts/somar.py", before: null, after: "print(1)", runs: true },
    ]);
    await approveSkillChange(deps(), marina.id, f.org.id, id);
    const now = await read(marina.id, skill.id);
    expect([now.source, now.files.map((x) => x.path)]).toEqual(["upload", ["references/metas.md", "scripts/somar.py"]]);
    await undoSkillUpdate(deps(), marina.id, f.org.id, skill.id);
    const back = await read(marina.id, skill.id);
    expect([back.source, back.files.map((x) => x.path)]).toEqual(["manual", ["references/metas.md"]]);
  });

  test("a version it had comes back with its files: at once by who answers for it, evaluated by who edits", async () => {
    const { marina, rafa, skill } = await marinasSkill("edit");
    await save(marina.id, skill.id, "Método novo.");
    await saveSkill(deps(), marina.id, f.org.id, {
      name: skill.name,
      description: DESCRIPTION,
      body: "Sem arquivos.",
      metadata: {},
      source: "upload",
      files: [],
    });
    const lines = await skillHistory(f.db, await read(rafa.id, skill.id), f.org.id);
    expect(lines.map((l) => [l.version, l.restorable])).toEqual([
      [3, false],
      [2, true],
      [1, true],
    ]);
    const { change } = await restoreSkillVersion(deps(), rafa.id, f.org.id, skill.id, 1);
    expect(change).toMatchObject({ status: "applied", kind: "restore", fromVersion: 1 });
    const now = await read(rafa.id, skill.id);
    expect([now.version, now.body, now.files.map((x) => x.path)]).toEqual([4, BODY, ["references/metas.md"]]);
    await restoreSkillVersion(deps(), marina.id, f.org.id, skill.id, 2);
    expect((await read(rafa.id, skill.id)).body).toBe("Método novo.");
    await expect(restoreSkillVersion(deps(), marina.id, f.org.id, skill.id, 99)).rejects.toMatchObject({
      code: "skill.version_gone",
    });
  });

  test("each version kept shows what it changed, its files too, to who sees the skill", async () => {
    const { marina, rafa, skill } = await marinasSkill("use");
    await saveSkill(deps(), marina.id, f.org.id, {
      name: skill.name,
      description: DESCRIPTION,
      body: "Método novo.",
      metadata: {},
      source: "upload",
      files: [{ path: "references/metas.md", data: new TextEncoder().encode("Março: 50") }],
    });
    expect(await getSkillVersion(deps(), rafa.id, f.org.id, skill.id, 2)).toMatchObject({
      before: { body: BODY },
      after: { body: "Método novo." },
      files: [{ path: "references/metas.md", before: "Março: 40", after: "Março: 50", runs: false }],
    });
    expect((await getSkillVersion(deps(), rafa.id, f.org.id, skill.id, 1)).before).toBeNull();
    await expect(getSkillVersion(deps(), rafa.id, f.org.id, skill.id, 7)).rejects.toMatchObject({
      code: "skill.version_gone",
    });
  });

  test("someone else answers for it: they are asked about what waits, and who was asked isn't any more", async () => {
    const { marina, rafa, skill } = await marinasSkill("suggest");
    await save(rafa.id, skill.id, `${BODY}\n4. Um.`);
    const luz = await addMember(f.db, f.org.id, "member", "luz");
    await changeSkillAccess(f.db, marina.id, f.org.id, skill.id, { responsibleUserId: luz.id }, f.pubsub);
    expect(await notices(marina.id)).toEqual([{ reason: "change", resolved: true }]);
    expect((await notices(luz.id)).sort((a, b) => String(a.reason).localeCompare(String(b.reason)))).toEqual([
      { reason: "change", resolved: false },
      { reason: "given", resolved: false },
    ]);
    expect((await waitingSkillChanges(f.db, luz.id, f.org.id)).decide.get(skill.id)).toBe(1);
    // Luz leaves: the change isn't left with nobody asked.
    await removeMember(f.db, f.owner.id, f.org.id, luz.id, { pubsub: f.pubsub });
    const heir = (await read(f.owner.id, skill.id)).responsibleUserId as string;
    expect((await notices(heir)).filter((n) => !n.resolved)).toEqual([{ reason: "change", resolved: false }]);
  });

  test("made personal, a team skill takes with it nothing that others had sent", async () => {
    const { marina, rafa, skill } = await marinasSkill("edit");
    const { change } = (await saveSkill(deps(), rafa.id, f.org.id, {
      name: skill.name,
      description: DESCRIPTION,
      body: BODY,
      metadata: {},
      source: "upload",
      files: [{ path: "scripts/soma.sh", data: new TextEncoder().encode("echo 1") }],
    })) as SkillSaved;
    expect(change?.status).toBe("waiting");
    const at = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: null,
      channelId: f.general.id,
      threadRootId: null,
      triggerMessageId: null,
    } as unknown as ToolContext;
    await changeSkillScope(at, marina.id, { id: skill.id, version: 1 }, "personal", undefined, deps());
    expect(await f.db.select().from(schema.skillChanges)).toEqual([]);
    const files = await f.db.select().from(schema.skillFiles).where(eq(schema.skillFiles.skillId, skill.id));
    expect(files.filter((x) => x.version < 0)).toEqual([]);
    expect((await notices(marina.id)).filter((n) => !n.resolved)).toEqual([]);
  });

  test("a deleted skill leaves nothing waiting on anyone", async () => {
    const { marina, rafa, skill } = await marinasSkill("suggest");
    const id = (await save(rafa.id, skill.id, `${BODY}\n4. Um.`)).change?.id as string;
    await deleteSkill(f.db, marina.id, f.org.id, skill.id);
    const [row] = await f.db
      .select()
      .from(schema.skillChanges)
      .where(and(eq(schema.skillChanges.id, id), eq(schema.skillChanges.orgId, f.org.id)));
    expect(row?.status).toBe("withdrawn");
    expect(await notices(marina.id)).toEqual([{ reason: "change", resolved: true }]);
  });
});
