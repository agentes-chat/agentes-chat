import type { Plugin } from "vite";
import { paletteBootColors, THEME_PALETTE_STORAGE_KEY } from "./src/lib/theme-palettes";

export function injectThemePalette(html: string) {
  return html
    .replace('/* THEME_PALETTE_KEY */ "agentes.themePalette"', JSON.stringify(THEME_PALETTE_STORAGE_KEY))
    .replace("/* THEME_PALETTE_COLORS */ {}", JSON.stringify(paletteBootColors()));
}

/** Share the palette catalog with the inline first-paint script in development and production. */
export function preloadThemePalette(): Plugin {
  return {
    name: "agentes:preload-theme-palette",
    transformIndexHtml: {
      order: "pre",
      handler: injectThemePalette,
    },
  };
}
