import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  changeSkillAccess,
  createRole,
  deleteRole,
  deleteSkill,
  ForbiddenError,
  getSkill,
  listSkills,
  removeMember,
  saveSkill,
  saveSkillText,
  setMemberRoles,
  setSkillAutoUpdate,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const deps = () => ({ db: f.db, blobs: f.artifactDeps.blobs });
const levelOf = async (userId: string, id: string) =>
  (await listSkills(f.db, userId, f.org.id)).find((s) => s.id === id)?.you;

/** Marina, who manages agents, installs a team skill; the workspace's owner looks on. */
async function marinasSkill() {
  f = await setup();
  const marina = await addMember(f.db, f.org.id, "admin", "marina");
  const skill = await saveSkill(deps(), marina.id, f.org.id, {
    name: "refunds",
    description: "When a customer asks for a refund.",
    body: "1. Check the order.",
    metadata: {},
    source: "manual",
  });
  return { marina, skill };
}

describe("who edits a team skill (ADR 0348)", () => {
  test("whoever made it answers for it, who manages agents edits it, and everyone else suggests", async () => {
    const { marina, skill } = await marinasSkill();
    const rafa = await addMember(f.db, f.org.id, "member", "rafa");
    expect(skill.responsibleUserId).toBe(marina.id);
    expect(await levelOf(marina.id, skill.id)).toEqual({ level: "edit", manages: true, answers: true });
    expect(await levelOf(f.owner.id, skill.id)).toEqual({ level: "edit", manages: true, answers: false });
    expect(await levelOf(rafa.id, skill.id)).toEqual({ level: "suggest", manages: false, answers: false });
  });

  test("the highest level a person gets, by name, by role or as everyone, is theirs", async () => {
    const { marina, skill } = await marinasSkill();
    const rafa = await addMember(f.db, f.org.id, "member", "rafa");
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const support = await createRole(f.db, f.owner.id, f.org.id, { name: "Support", permissions: [] });
    await setMemberRoles(f.db, f.owner.id, f.org.id, bia.id, [support.id]);
    await changeSkillAccess(f.db, marina.id, f.org.id, skill.id, {
      everyone: "use",
      editors: { userIds: [], roleIds: [support.id] },
      suggesters: { userIds: [rafa.id, bia.id], roleIds: [] },
    });
    expect((await levelOf(bia.id, skill.id))?.level).toBe("edit");
    expect((await levelOf(rafa.id, skill.id))?.level).toBe("suggest");
    const luz = await addMember(f.db, f.org.id, "member", "luz");
    expect((await levelOf(luz.id, skill.id))?.level).toBe("use");

    // A role that is gone gives nothing, and saving the lists again doesn't send it.
    await deleteRole(f.db, f.owner.id, f.org.id, support.id);
    expect((await levelOf(bia.id, skill.id))?.level).toBe("suggest");
    expect((await getSkill(f.db, marina.id, f.org.id, skill.id)).access.editors.roleIds).toEqual([]);
  });

  test("only who answers for it or manages agents sets the levels, passes it on, updates or deletes it", async () => {
    const { marina, skill } = await marinasSkill();
    const rafa = await addMember(f.db, f.org.id, "member", "rafa");
    const refused = { code: "skill.not_manager" };
    const edits = { editors: { userIds: [rafa.id], roleIds: [] } };
    await expect(changeSkillAccess(f.db, rafa.id, f.org.id, skill.id, edits)).rejects.toMatchObject(refused);
    await changeSkillAccess(f.db, marina.id, f.org.id, skill.id, edits);
    await expect(deleteSkill(f.db, rafa.id, f.org.id, skill.id)).rejects.toMatchObject(refused);
    await expect(setSkillAutoUpdate(f.db, rafa.id, f.org.id, skill.id, true)).rejects.toMatchObject(refused);

    // Passed on: Rafa decides from now on, and Marina goes on editing it.
    const passed = await changeSkillAccess(f.db, marina.id, f.org.id, skill.id, { responsibleUserId: rafa.id });
    expect(passed.responsibleUserId).toBe(rafa.id);
    expect(passed.access.editors.userIds).toEqual([marina.id]);
    expect(await levelOf(rafa.id, skill.id)).toEqual({ level: "edit", manages: true, answers: true });
    await expect(
      changeSkillAccess(f.db, rafa.id, f.org.id, skill.id, { responsibleUserId: "nobody" }),
    ).rejects.toMatchObject({ code: "skill.responsible_not_member" });
    await deleteSkill(f.db, rafa.id, f.org.id, skill.id);
  });

  test("someone who only uses it is refused its text's change; the person responsible needs no other permission", async () => {
    const { marina, skill } = await marinasSkill();
    const rafa = await addMember(f.db, f.org.id, "member", "rafa");
    await changeSkillAccess(f.db, marina.id, f.org.id, skill.id, { everyone: "use" });
    const text = { description: skill.description, body: "1. Check the order twice.", version: 1 };
    await expect(saveSkillText(deps(), rafa.id, f.org.id, skill.id, text)).rejects.toBeInstanceOf(ForbiddenError);
    await changeSkillAccess(f.db, marina.id, f.org.id, skill.id, { responsibleUserId: rafa.id });
    const saved = await saveSkillText(deps(), rafa.id, f.org.id, skill.id, text);
    expect([saved.version, saved.body]).toEqual([2, text.body]);
  });

  test("when they leave, their skills go where their agents go and they leave every list", async () => {
    const { marina, skill } = await marinasSkill();
    await f.db.update(schema.agents).set({ ownerUserId: marina.id }).where(eq(schema.agents.id, f.agent.id));
    const other = await saveSkill(deps(), f.owner.id, f.org.id, {
      name: "tone",
      description: "How we write.",
      body: "Short.",
      metadata: {},
      source: "manual",
    });
    await changeSkillAccess(f.db, f.owner.id, f.org.id, other.id, { editors: { userIds: [marina.id], roleIds: [] } });
    await removeMember(f.db, f.owner.id, f.org.id, marina.id);
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    const [mine, tone] = await Promise.all([skill.id, other.id].map((id) => getSkill(f.db, f.owner.id, f.org.id, id)));
    expect(mine?.responsibleUserId).toBe(agent?.ownerUserId as string);
    expect(tone?.access.editors.userIds).toEqual([]);
  });
});
