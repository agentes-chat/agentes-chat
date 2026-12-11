/**
 * "Does this person answer for the agent?" is never `agent.ownerUserId === them`, run in CI via
 * `bun run check:agent-owner`. Since a role can answer for an agent (ADR 0085, addendum of 2026-11-21), such an agent's
 * `ownerUserId` is null, and that comparison leaves out everyone who holds the role. It was fixed one place at a time
 * four times in a week (cbeab90af8, fbad6d1ffc, 96b7a552dd, 5de31aa2f7), the first of those fixes adding one more.
 *
 * The check asks the TypeScript checker, not the text: it flags `===`, `!==`, `==` and `!=` on an `ownerUserId` whose
 * object's type also has `ownerRoleId`, or that was declared beside one (an agent, as the database, the API and the
 * apps type it, a `Pick` of it included), so a skill's, a computer's or a mailbox's own `ownerUserId` stays out; and
 * on a name that copies one (`const { ownerUserId } = agent`, `const owner = agent.ownerUserId`). A
 * comparison with `null` or `undefined` asks whether there is an owner person, which is fine. Where one person is truly
 * meant (whose plan, whose sign-in, the owner person to name), the line or the one before says why:
 * `// agent-owner: <why>`. There is no list of exceptions: every comparison in the code was read, and is fixed or says
 * why, so any other fails.
 */
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { type Node, type SourceFile, SyntaxKind } from "typescript/unstable/ast";
import { API } from "typescript/unstable/async";

/** The projects that read an agent's owner: the server's and the apps'. */
export const PROJECTS = ["packages/engine", "apps/server", "packages/client", "apps/web", "apps/mobile"];

/** Where the rule itself lives: `ownsAgent` and its kin in the engine, `ownsAgentAs`/`ownsAgentMe` in the apps. */
export const RULE_FILES = new Set(["packages/engine/src/audience.ts", "packages/client/src/lib/agent-owner.ts"]);

export const MARKER = /\/\/\s*agent-owner:\s*\S/;

export const HOW =
  "A role can answer for an agent (ADR 0085, addendum of 2026-11-21), and then its ownerUserId is null. Ask " +
  "ownsAgent(agent, userId, roleIds) or managesAgent in the engine, ownsAgentMe(agent, meId) or ownsAgentAs(agent, " +
  "userId, roleIds) in the apps (packages/client/src/lib/agent-owner.ts), and name the owner with ownerNameOf. Where " +
  "one person is truly meant (whose plan, whose sign-in), say why on the line or the one before: // agent-owner: <why>";

export interface Comparison {
  /** From the repository's root. */
  file: string;
  line: number;
  /** The line, trimmed. */
  text: string;
}

const COMPARE = new Set<SyntaxKind>([
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
]);

/** The few fields read here of the AST's nodes, which the API types as a union of every kind. */
interface Loose {
  kind: SyntaxKind;
  end: number;
  text?: string;
  name?: Loose;
  propertyName?: Loose;
  initializer?: Loose;
  expression?: Loose;
  left?: Loose;
  right?: Loose;
  operatorToken?: Loose;
  parent?: Loose;
  members?: readonly Loose[];
  properties?: readonly Loose[];
  type?: Loose;
  typeName?: Loose;
  typeArguments?: readonly Loose[];
  types?: readonly Loose[];
  forEachChild(visit: (node: Loose) => void): void;
}

/** What the API's types say of the alias they were written through (`Pick<Agent, …>`, `type ChainAgent = …`). */
interface Aliased {
  getAliasSymbol?(): unknown;
  getAliasTypeArguments?(): unknown;
}
type AliasSymbol = { name: string; declarations?: readonly { resolve(project: unknown): unknown }[] };

/** The utility types that keep an agent's fields, so what they make of one is still an agent's. */
const PICKS = new Set(["Pick", "Omit", "Partial", "Required", "Readonly", "NonNullable"]);

/** What keeps the value it wraps: `(x)`, `x!`, `x as T`, `x satisfies T`. */
const WRAPS = new Set<SyntaxKind>([
  SyntaxKind.NonNullExpression,
  SyntaxKind.ParenthesizedExpression,
  SyntaxKind.AsExpression,
  SyntaxKind.SatisfiesExpression,
  SyntaxKind.TypeAssertionExpression,
]);

/** The value an expression stands for: its wrappers taken off, and a default after it (`x ?? null`, `x || ""`). */
const bare = (node: Loose): Loose => {
  let e = node;
  for (;;) {
    if (WRAPS.has(e.kind) && e.expression) e = e.expression;
    else if (
      e.kind === SyntaxKind.BinaryExpression &&
      e.left &&
      (e.operatorToken?.kind === SyntaxKind.QuestionQuestionToken || e.operatorToken?.kind === SyntaxKind.BarBarToken)
    )
      e = e.left;
    else return e;
  }
};

const nothing = (node: Loose) =>
  node.kind === SyntaxKind.NullKeyword || (node.kind === SyntaxKind.Identifier && node.text === "undefined");

const readsOwner = (e: Loose) => e.kind === SyntaxKind.PropertyAccessExpression && e.name?.text === "ownerUserId";

/** Where `x.ownerUserId` is read: the object (`x`, or a destructuring pattern) and the field's name when written. */
interface Read {
  object: Loose;
  name?: Loose;
}

/**
 * The read a local copies, when it is declared as a copy of an `ownerUserId`: `const { ownerUserId } = agent`,
 * `{ ownerUserId: owner }`, a parameter `({ ownerUserId }: Agent)`, or `const owner = agent.ownerUserId`.
 */
const copyOf = (declaration: Loose): Read | undefined => {
  if (declaration.kind === SyntaxKind.BindingElement && declaration.parent?.kind === SyntaxKind.ObjectBindingPattern)
    return (declaration.propertyName ?? declaration.name)?.text === "ownerUserId"
      ? { object: declaration.parent }
      : undefined;
  const init = declaration.kind === SyntaxKind.VariableDeclaration && declaration.initializer;
  const read = init ? bare(init) : undefined;
  return read && readsOwner(read) && read.expression ? { object: read.expression, name: read.name } : undefined;
};

/**
 * Every comparison of an agent's `ownerUserId` in the projects' `src` folders under `root`, outside `RULE_FILES` and
 * the lines a marker explains, in file and line order.
 */
export async function ownerComparisons(
  root: string,
  projects: readonly string[] = PROJECTS,
  ruleFiles: ReadonlySet<string> = RULE_FILES,
): Promise<Comparison[]> {
  const api = new API({ cwd: root });
  try {
    const snapshot = await api.updateSnapshot({ openProjects: projects.map((p) => join(root, p, "tsconfig.json")) });
    const found: Comparison[] = [];
    const seen = new Set<string>();
    for (const dir of projects) {
      const project = snapshot.getProject(join(root, dir, "tsconfig.json"));
      if (!project) throw new Error(`no TypeScript project at ${dir}/tsconfig.json`);
      const { program, checker } = project;
      for (const fileName of await program.getSourceFileNames()) {
        const file = relative(root, fileName);
        if (!file.startsWith(`${dir}/src/`) || ruleFiles.has(file) || seen.has(file)) continue;
        seen.add(file);
        const text = readFileSync(fileName, "utf8");
        if (!text.includes("ownerUserId")) continue;
        const source = (await program.getSourceFile(fileName)) as SourceFile | undefined;
        if (!source) continue;
        // One per comparison: `a.ownerUserId === b.ownerUserId` is one place to read. A side that is a plain name may
        // be a copy of one (`copies`: the names declared as one in this file), resolved below.
        const compared: { at?: Loose; read?: Read; names: Loose[] }[] = [];
        const copies = new Set<string>();
        const visit = (node: Loose) => {
          const copy = copyOf(node);
          if (copy && node.name?.kind === SyntaxKind.Identifier && node.name.text) copies.add(node.name.text);
          const { left, right, operatorToken } = node;
          if (
            node.kind === SyntaxKind.BinaryExpression &&
            left &&
            right &&
            operatorToken &&
            COMPARE.has(operatorToken.kind)
          ) {
            const sides = [bare(left), bare(right)];
            const owner = sides.find(readsOwner);
            const names = sides.filter((e) => e.kind === SyntaxKind.Identifier);
            if (sides.some(nothing)) {
              // Whether there is an owner person at all: fine.
            } else if (owner?.name && owner.expression)
              compared.push({ at: owner.name, read: { object: owner.expression, name: owner.name }, names: [] });
            else if (names.length > 0) compared.push({ names });
          }
          node.forEachChild(visit);
        };
        visit(source as unknown as Loose);
        const lines = text.split("\n");
        // The read a compared name copies, from its declaration.
        const copied = async (local: Loose): Promise<Read | undefined> => {
          if (!local.text || !copies.has(local.text)) return undefined;
          const symbol = await checker.getSymbolAtLocation(local as unknown as Node);
          for (const declaration of symbol?.declarations ?? []) {
            const node = (await declaration.resolve(project)) as unknown as Loose | undefined;
            const read = node && copyOf(node);
            if (read) return read;
          }
          return undefined;
        };
        // An agent's: its object's type has `ownerRoleId`, or picks from one that has (`Pick<Agent, …>`, `Omit<…>`,
        // `Partial<…>`, in place or through an alias, any side of an `&` or a `|`), or the field was declared beside
        // one. A row type such as the database's `$inferSelect` makes its fields from a list of names, so they keep no
        // declaration, and what is cut from it (`Pick<Approval, "ownerUserId">`) no longer has `ownerRoleId`.
        type Checked = NonNullable<Awaited<ReturnType<typeof checker.getTypeAtLocation>>>;
        const hasRole = async (type: Checked | undefined, depth = 0): Promise<boolean> => {
          if (!type || depth > 6) return false;
          if (await checker.getPropertyOfType(type, "ownerRoleId")) return true;
          if (type.isIntersectionType() || type.isUnionType()) {
            for (const part of await type.getTypes()) if (await hasRole(part, depth + 1)) return true;
          }
          const aliased = type as unknown as Aliased;
          const alias = (await aliased.getAliasSymbol?.()) as AliasSymbol | undefined;
          if (alias && PICKS.has(alias.name)) {
            const args = (await aliased.getAliasTypeArguments?.()) as readonly Checked[] | undefined;
            return hasRole(args?.[0], depth + 1);
          }
          for (const declaration of alias?.declarations ?? []) {
            const written = ((await declaration.resolve(project)) as Loose | undefined)?.type;
            if (written && (await writtenHasRole(written, depth + 1))) return true;
          }
          return false;
        };
        // The same, of a type as an alias writes it: `Pick<Approval, …> & Partial<Pick<Approval, …>>`.
        const writtenHasRole = async (node: Loose, depth: number): Promise<boolean> => {
          if (depth > 6) return false;
          if (node.types) {
            for (const part of node.types) if (await writtenHasRole(part, depth + 1)) return true;
            return false;
          }
          if (node.kind === SyntaxKind.ParenthesizedType && node.type) return writtenHasRole(node.type, depth + 1);
          const from = node.typeName?.text && PICKS.has(node.typeName.text) ? node.typeArguments?.[0] : undefined;
          return Boolean(from) && hasRole(await checker.getTypeAtLocation(from as unknown as Node), depth + 1);
        };
        const roleOwnable = async ({ object, name }: Read) => {
          const type = await checker.getTypeAtLocation(object as unknown as Node);
          const solid = type && (await checker.getNonNullableType(type));
          if (!solid) return false;
          if (await hasRole(solid)) return true;
          const symbol = name
            ? await checker.getSymbolAtLocation(name as unknown as Node)
            : await checker.getPropertyOfType(solid, "ownerUserId");
          for (const declaration of symbol?.declarations ?? []) {
            const parent = ((await declaration.resolve(project)) as unknown as Loose | undefined)?.parent;
            const siblings = parent?.members ?? parent?.properties ?? [];
            if (siblings.some((m) => m.name?.text === "ownerRoleId")) return true;
          }
          return false;
        };
        for (const c of compared) {
          let { read, at } = c;
          for (const name of c.names) {
            if (read) break;
            read = await copied(name);
            at = name;
          }
          if (!read || !at || !(await roleOwnable(read))) continue;
          const line = text.slice(0, at.end).split("\n").length;
          if (MARKER.test(lines[line - 1] ?? "") || MARKER.test(lines[line - 2] ?? "")) continue;
          found.push({ file, line, text: (lines[line - 1] ?? "").trim() });
        }
      }
    }
    return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  } finally {
    await api.close();
  }
}

if (import.meta.main) {
  const found = await ownerComparisons(join(import.meta.dir, ".."));
  for (const c of found) console.error(`${c.file}:${c.line} compares an agent's ownerUserId: ${c.text}`);
  if (found.length > 0) {
    console.error(`\n${HOW}\n`);
    process.exit(1);
  }
  console.log("agent owner ok: every comparison of an agent's ownerUserId reads ownsAgent or says why");
}
