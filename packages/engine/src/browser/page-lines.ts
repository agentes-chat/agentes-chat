/** A page as an agent reads it, which its browser writes: a line for each control, and one for a row of alike ones. */
const TEXT = '"(?:[^"\\\\]|\\\\.)*"';
const LINE = new RegExp(`^(?:e?\\d+ )?(\\S+) (?:in a row, )?(${TEXT})(?: by (${TEXT}))?(.*)$`);

export interface PageLine {
  /** What it is: `button`, `select`. */
  kind: string;
  name: string;
  /** The words it stands by, when others have its name. */
  by: string;
  /** What it holds: ` = "120"`, ` pressed`, ` collapsed`. */
  holds: string;
}

/** Its controls. The text of the page, which comes after them, is left out. */
export const pageLines = (page: string) =>
  (page.split("\nText:")[0] ?? "").split("\n").filter((line) => /^e?\d+ /.test(line));
/** Those that work can begin at, without their handles: a link leads away, and a question folded up is for reading. */
export const placesIn = (page: string) =>
  pageLines(page)
    .filter((line) => !/^e\d+ (link|summary) /.test(line))
    .slice(0, 160)
    .map((line) => line.replace(/^e\d+ /, "").slice(0, 160));

export function pageLine(line: string): PageLine | undefined {
  const [, kind = "", name = "", by = '""', holds = ""] = LINE.exec(line) ?? [];
  try {
    return name ? { kind, name: String(JSON.parse(name)), by: String(JSON.parse(by)), holds } : undefined;
  } catch {
    // Cut in the middle of a name.
  }
}

export const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** As a script names it: `Notes @ Bass`. */
export const calledAs = ({ name, by }: Pick<PageLine, "name" | "by">) => (by ? `${name} @ ${by}` : name);
