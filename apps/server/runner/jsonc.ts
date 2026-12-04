/**
 * JSON with comments and trailing commas, as OpenCode's own `opencode.json(c)` allows.
 *
 * Strings are copied verbatim (so `//` inside a value survives); a comment is dropped, and a `,` that only
 * separates the next `}` or `]` is dropped with it.
 */
export function parseJsonc(text: string): unknown {
  return JSON.parse(stripJsonc(text));
}

/** `text` without its comments and trailing commas. */
export function stripJsonc(text: string): string {
  let out = "";
  let line = false;
  let block = false;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (line) {
      if (c === "\n" || c === "\r") {
        line = false;
        out += c;
      }
      continue;
    }
    if (block) {
      if (c === "*" && next === "/") {
        block = false;
        i++;
      }
      continue;
    }
    if (quoted) {
      out += c;
      if (c === "\\") {
        if (next !== undefined) {
          out += next;
          i++;
        }
        continue;
      }
      if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') {
      quoted = true;
      out += c;
      continue;
    }
    if (c === "/" && next === "/") {
      line = true;
      i++;
      continue;
    }
    if (c === "/" && next === "*") {
      block = true;
      i++;
      continue;
    }
    if (c === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j] ?? "")) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += c;
  }
  return out;
}
