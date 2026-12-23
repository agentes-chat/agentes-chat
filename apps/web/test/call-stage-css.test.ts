import { describe, expect, test } from "bun:test";

const read = (path: string) => Bun.file(new URL(`../src/${path}`, import.meta.url).pathname).text();
/** What a rule of the sheet says, by its exact selector. */
const rule = (css: string, selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`no rule for ${selector}`);
  return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
};

describe("the call's stage", () => {
  test("a strip's tile has a height of its own: WebKit keeps the one the grid gave it otherwise", async () => {
    const css = await read("calls/calls.css");
    expect(rule(css, ".call-grid[data-fit] > .call-tile-slot,\n.call-mini__tiles > .call-tile-slot")).toContain(
      "height: var(--tile-h)",
    );
    const tile = rule(css, ".call-stage__strip > .call-tile-slot");
    expect(tile).toContain("height: calc(var(--strip-tile-w) * 9 / 16)");
    expect(tile).toContain("aspect-ratio: auto");
  });

  test("the captions keep their whole room from the first line, so what is over them never moves", async () => {
    const box = rule(await read("calls/calls.css"), ".call-captions");
    expect(box).toContain("height: var(--captions-h, calc(var(--space-6) * 5))");
    expect(box).not.toContain("max-height");
  });

  test("a small tile's screen has arrows with no name on them", async () => {
    const css = await read("calls/calls.css");
    const small = css.slice(css.indexOf("@container (max-width: 279px)"));
    expect(small.slice(0, small.indexOf("\n}"))).toMatch(
      /:is\(\.lf-cur__tag, \.brw-cur__who, \.brw-cur__mark\) \{\s+display: none;/,
    );
  });

  test("on the film a caption is whole or out of sight: they fill the box from its foot and wrap past its top", async () => {
    const css = await read("recorder/recording-view.css");
    const box = rule(css, ".rec-view .call-captions");
    expect(box).toContain("flex-flow: column-reverse wrap");
    expect(box).toContain("overflow: hidden");
    expect(rule(css, ".rec-view .call-captions > .call-captions__line")).toContain("width: 100%");
  });
});
