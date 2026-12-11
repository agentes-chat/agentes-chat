import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownerComparisons } from "./check-agent-owner";

const root = mkdtempSync(join(tmpdir(), "agent-owner-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const project = (files: Record<string, string>) => {
  mkdirSync(join(root, "app", "src"), { recursive: true });
  writeFileSync(
    join(root, "app", "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["src"] }),
  );
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, "app", "src", name), text);
};

describe("which comparisons it reads", () => {
  test("an agent's owner person compared to someone, through a Pick of it too; not a skill's, not a presence check", async () => {
    project({
      "types.ts": [
        "export interface Agent { id: string; ownerUserId: string | null; ownerRoleId: string | null }",
        "export interface Skill { id: string; ownerUserId: string | null }",
        "",
      ].join("\n"),
      "use.ts": [
        'import type { Agent, Skill } from "./types";',
        "export const mine = (agent: Agent, me: string) => agent.ownerUserId === me;",
        "export const skillMine = (skill: Skill, me: string) => skill.ownerUserId === me;",
        "export const ownerless = (agent: Agent) => agent.ownerUserId === null || agent.ownerUserId !== undefined;",
        "export const steps = (agent: Pick<Agent, 'ownerUserId'>, me: string) => (agent.ownerUserId !== me ? [] : [1]);",
        "export const same = (a: Agent, b?: Agent) => a.ownerUserId === b?.ownerUserId;",
        "// agent-owner: whose sign-in it is, one person's.",
        "export const signIn = (agent: Agent, pairer: string) => pairer === agent.ownerUserId;",
        "",
      ].join("\n"),
    });
    expect(await ownerComparisons(root, ["app"], new Set())).toEqual([
      {
        file: "app/src/use.ts",
        line: 2,
        text: "export const mine = (agent: Agent, me: string) => agent.ownerUserId === me;",
      },
      {
        file: "app/src/use.ts",
        line: 5,
        text: "export const steps = (agent: Pick<Agent, 'ownerUserId'>, me: string) => (agent.ownerUserId !== me ? [] : [1]);",
      },
      // Two agents' owner persons: one place to read, said once.
      {
        file: "app/src/use.ts",
        line: 6,
        text: "export const same = (a: Agent, b?: Agent) => a.ownerUserId === b?.ownerUserId;",
      },
    ]);
  }, 30_000);

  // Capy's note on the first version: a destructured `ownerUserId` compared to someone wasn't read.
  test("a copy of an agent's owner person compared to someone: destructured, renamed, a parameter, a const", async () => {
    project({
      "types.ts": [
        "export interface Agent { id: string; ownerUserId: string | null; ownerRoleId: string | null }",
        "export interface Skill { id: string; ownerUserId: string | null }",
        "",
      ].join("\n"),
      "use.ts": [
        'import type { Agent, Skill } from "./types";',
        "export function mine(agent: Agent, me: string) {",
        "  const { ownerUserId } = agent;",
        "  return ownerUserId === me;",
        "}",
        "export function renamed(agent: Pick<Agent, 'ownerUserId'>, me: string) {",
        "  const { ownerUserId: owner } = agent;",
        "  return me !== owner;",
        "}",
        "export const param = ({ ownerUserId }: Agent, me: string) => ownerUserId === me;",
        "export function copied(agent: Agent, me: string) {",
        "  const owner = agent.ownerUserId;",
        "  return owner === me;",
        "}",
        // Capy's second note: a copy with a default after it is still a copy, and so is a side written that way.
        "export function defaulted(agent: Agent, me: string) {",
        "  const owner = agent.ownerUserId ?? null;",
        '  const who = (agent.ownerUserId || "") as string;',
        "  return owner === me || who === me || (agent.ownerUserId ?? null) === me;",
        "}",
        "export function picked(agent: Pick<Agent, 'id' | 'ownerUserId'>, me: string) {",
        "  const owner = agent.ownerUserId ?? null;",
        "  return me === owner;",
        "}",
        // A row type as the database's `$inferSelect` makes it: keys remapped, so its fields keep no declaration.
        "type Row = { [K in keyof Agent as K]: Agent[K] };",
        "type ChainAgent = Pick<Row, 'id' | 'ownerUserId'>;",
        "export const chain = (agent: ChainAgent, me: string) => agent.ownerUserId === me;",
        "export const inline = (agent: Omit<Row, 'ownerRoleId'>, me: string) => agent.ownerUserId === me;",
        "export function skill(s: Skill, me: string) {",
        "  const { ownerUserId } = s;",
        "  const owner = s.ownerUserId;",
        "  return ownerUserId === me || owner === me;",
        "}",
        "export function presence(agent: Agent) {",
        "  const { ownerUserId } = agent;",
        "  return ownerUserId === null;",
        "}",
        "export function plain(me: string, ownerUserId: string) {",
        "  return ownerUserId === me;",
        "}",
        "",
      ].join("\n"),
    });
    const found = await ownerComparisons(root, ["app"], new Set());
    expect(found.map((c) => c.line)).toEqual([4, 8, 10, 13, 18, 18, 18, 22, 26, 27]);
  }, 30_000);

  // Capy's third note: a type joined from picks (`Pick<…> & Partial<Pick<…>>`, an approval's `Coverable`) was not read.
  test("an agent's owner read through an intersection, a union or another utility type of a row", async () => {
    project({
      "types.ts": [
        "export interface Agent { id: string; ownerUserId: string | null; ownerRoleId: string | null }",
        "export interface Skill { id: string; ownerUserId: string | null }",
        "",
      ].join("\n"),
      "use.ts": [
        'import type { Agent, Skill } from "./types";',
        // As the database's rows are made: from a list of names, so no field keeps a declaration to read.
        'type Row = { [K in "id" | "ownerUserId" | "ownerRoleId"]: Agent[K] };',
        "type Coverable = Pick<Row, 'ownerUserId'> & Partial<Pick<Row, 'id'>>;",
        "export const covered = (a: Coverable, me: string) => a.ownerUserId === me;",
        "export const joined = (a: Pick<Row, 'ownerUserId'> & { extra: number }, me: string) => a.ownerUserId === me;",
        "export const frozen = (a: Readonly<Pick<Row, 'id' | 'ownerUserId'>>, me: string) => a.ownerUserId === me;",
        "type Owned = Partial<Pick<Row, 'ownerUserId'>> & Pick<Row, 'id'>;",
        "export function copy(a: Owned, me: string) {",
        "  const owner = a.ownerUserId ?? null;",
        "  return owner === me;",
        "}",
        'type SkillRow = { [K in "id" | "ownerUserId"]: Skill[K] };',
        "export const skill = (s: Pick<SkillRow, 'ownerUserId'> & { extra: number }, me: string) => s.ownerUserId === me;",
        "type Either = Pick<Row, 'ownerUserId'> | Pick<SkillRow, 'ownerUserId'>;",
        "export const either = (a: Either, me: string) => a.ownerUserId === me;",
        "",
      ].join("\n"),
    });
    const found = await ownerComparisons(root, ["app"], new Set());
    expect(found.map((c) => c.line)).toEqual([4, 5, 6, 10, 15]);
  }, 30_000);
});
