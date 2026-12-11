/**
 * Every ADR has a number of its own and one row in docs/adr/README.md, run in CI via `bun run check:adrs`. Branches
 * opened at the same time each take "the next number", and both merge: two ADR 0189s, two 0098s (renumbered by hand
 * in d7870ebfa8 and 588fa6cf33), two 0210s, one without its row, until ADR 0277 took one's place. A citation then
 * names two decisions, and the index hides one.
 */
import { readdirSync, readFileSync } from "node:fs";

export interface Adr {
  /** The file's name in docs/adr, `0294-outbound-allow-lists.md`. */
  file: string;
  /** Its first line, `# 0277. Private networks…`. */
  heading: string;
}

const ADR_FILE = /^(\d{4})-.+\.md$/;
const ROW = /^\|\s*\[(\d{4})\]\(([^)]+)\)/gm;

/** What is wrong with the ADRs and their index, each as a sentence that says what to do. */
export function adrProblems(adrs: Adr[], index: string): string[] {
  const problems: string[] = [];
  const numberOf = (file: string) => ADR_FILE.exec(file)?.[1] ?? "";
  const highest = Math.max(0, ...adrs.map((a) => Number(numberOf(a.file))));
  const next = String(highest + 1).padStart(4, "0");

  const byNumber = new Map<string, string[]>();
  for (const { file } of adrs) byNumber.set(numberOf(file), [...(byNumber.get(numberOf(file)) ?? []), file]);
  for (const [n, files] of byNumber) {
    if (files.length < 2) continue;
    problems.push(
      `ADR ${n} is taken more than once (${files.join(", ")}). The one that reached main later takes the next number ` +
        `no branch has taken (${next} here; branches: git log --all --format= --name-only -- 'docs/adr/[0-9]*' | sort -u | tail -3), ` +
        `with its file name, its heading, its row and every "ADR ${n}" that means it.`,
    );
  }

  for (const { file, heading } of adrs) {
    if (!new RegExp(`^# ${numberOf(file)}\\b`).test(heading))
      problems.push(
        `docs/adr/${file} starts with "${heading}": its heading names its own number, "# ${numberOf(file)}. <title>".`,
      );
  }

  const rows = [...index.matchAll(ROW)].map((m) => ({ n: m[1] as string, file: m[2] as string }));
  const rowsOf = new Map<string, number>();
  for (const row of rows) rowsOf.set(row.file, (rowsOf.get(row.file) ?? 0) + 1);
  const files = new Set(adrs.map((a) => a.file));
  for (const { file } of adrs) {
    const count = rowsOf.get(file) ?? 0;
    if (count === 0)
      problems.push(
        `docs/adr/${file} has no row in docs/adr/README.md: add one in number order, saying what it decides.`,
      );
    if (count > 1) problems.push(`docs/adr/${file} has ${count} rows in docs/adr/README.md: keep one.`);
  }
  for (const { n, file } of rows) {
    if (!files.has(file))
      problems.push(`docs/adr/README.md links ${file}, which isn't in docs/adr: link the file's name as it is now.`);
    else if (numberOf(file) !== n)
      problems.push(`docs/adr/README.md shows [${n}] for ${file}: show [${numberOf(file)}].`);
  }
  return problems;
}

if (import.meta.main) {
  const dir = "docs/adr";
  const adrs = readdirSync(dir)
    .filter((file) => ADR_FILE.test(file))
    .map((file) => ({ file, heading: readFileSync(`${dir}/${file}`, "utf8").split("\n", 1)[0] ?? "" }));
  const problems = adrProblems(adrs, readFileSync(`${dir}/README.md`, "utf8"));
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  console.log(`adrs ok: ${adrs.length}, one number and one row each`);
}
