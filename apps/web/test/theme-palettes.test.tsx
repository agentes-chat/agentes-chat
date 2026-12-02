import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, fireEvent, render } from "@testing-library/react";
import { contrastRatio } from "../../../packages/tokens/src/accent";
import { paletteTokens, renderPaletteTokens } from "../../../scripts/theme-palettes";
import { STORAGE_KEYS } from "../src/lib/storage";
import { ThemeProvider, useTheme } from "../src/lib/theme";
import { THEME_PALETTE_STORAGE_KEY, THEME_PALETTES } from "../src/lib/theme-palettes";
import { injectThemePalette } from "../vite-theme-palette";

const index = await Bun.file(new URL("../index.html", import.meta.url)).text();

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.palette;
  delete document.documentElement.dataset.theme;
});

function firstPaint(mode: string | null, palette: string | null, systemDark: boolean) {
  const html = injectThemePalette(index);
  const script = /<script>\s*\/\/ Apply the saved[\s\S]*?<\/script>/.exec(html)?.[0];
  if (!script) throw new Error("Missing theme boot script");
  const doc = new DOMParser().parseFromString("<html></html>", "text/html");
  const storage = {
    getItem: (key: string) => (key === STORAGE_KEYS.theme ? mode : key === THEME_PALETTE_STORAGE_KEY ? palette : null),
  };
  new Function("document", "localStorage", "matchMedia", script.slice(8, -9))(doc, storage, () => ({
    matches: systemDark,
  }));
  return {
    mode: doc.documentElement.dataset.theme,
    palette: doc.documentElement.dataset.palette,
    background: doc.documentElement.style.getPropertyValue("--boot-side"),
  };
}

describe("device color palettes", () => {
  test("the first paint uses the saved palette and mode, or the system and its available variant", () => {
    expect(firstPaint("light", "catppuccin", true)).toEqual({
      mode: "light",
      palette: "catppuccin",
      background: "#eff1f5",
    });
    expect(firstPaint(null, "dracula", true)).toEqual({
      mode: "dark",
      palette: "dracula",
      background: "#282a36",
    });
    expect(firstPaint(null, "dracula", false)).toEqual({ mode: "light", palette: undefined, background: "" });
    expect(firstPaint("dark", "constructor", false)).toEqual({ mode: "dark", palette: undefined, background: "" });
  });

  test("changing modes keeps the palette preference and reload restores it", () => {
    const root = document.documentElement;
    function Controls() {
      const { setPreference, setPalette } = useTheme();
      return (
        <>
          <button type="button" onClick={() => setPalette("dracula")}>
            Dracula
          </button>
          <button type="button" onClick={() => setPreference("light")}>
            Light
          </button>
          <button type="button" onClick={() => setPreference("dark")}>
            Dark
          </button>
          <button type="button" onClick={() => setPalette("rooms")}>
            Default
          </button>
        </>
      );
    }

    localStorage.setItem(STORAGE_KEYS.theme, "dark");
    const open = () =>
      render(
        <ThemeProvider>
          <Controls />
        </ThemeProvider>,
      );
    const view = open();
    fireEvent.click(view.getByText("Dracula"));
    expect(root.dataset.palette).toBe("dracula");
    expect(root.hasAttribute("data-theme-switching")).toBe(true);
    fireEvent.click(view.getByText("Light"));
    expect(root.dataset.theme).toBe("light");
    expect(root.dataset.palette).toBeUndefined();
    expect(localStorage.getItem(THEME_PALETTE_STORAGE_KEY)).toBe("dracula");
    view.unmount();

    const reopened = open();
    fireEvent.click(reopened.getByText("Dark"));
    expect(root.dataset.palette).toBe("dracula");
    fireEvent.click(reopened.getByText("Default"));
    expect(localStorage.getItem(THEME_PALETTE_STORAGE_KEY)).toBeNull();
    expect(root.dataset.palette).toBeUndefined();
  });

  test("every palette variant is in both token files and its text is legible on the app's surfaces", async () => {
    for (const path of [
      "../../../docs/design/design-system/tokens.css",
      "../../../packages/ui/src/styles/tokens.css",
    ]) {
      const css = await Bun.file(new URL(path, import.meta.url)).text();
      const compact = (value: string) => value.replace(/\s+/g, "");
      expect(compact(css)).toContain(compact(renderPaletteTokens()));
    }
    for (const { id, colors } of THEME_PALETTES) {
      for (const mode of ["light", "dark"] as const) {
        const values = colors[mode];
        if (!values) continue;
        const tokens = paletteTokens(mode, values);
        for (const fg of [tokens.ink, tokens.muted, tokens.faint, tokens.agent, tokens.ok, tokens.danger]) {
          for (const bg of [tokens.side, tokens.pane, tokens.raised, tokens["raised-2"], tokens["chosen-bg"]]) {
            expect({ id, mode, passes: contrastRatio(fg, bg) >= 4.5 }).toEqual({ id, mode, passes: true });
          }
        }
      }
    }
  });
});
