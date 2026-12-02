import catalog from "./theme-palettes.json";

type ThemeMode = "light" | "dark";
type SourcePalette = (typeof catalog)[number];
type Palette = Omit<SourcePalette, "colors"> & { colors: Partial<SourcePalette["colors"]> };

export const DEFAULT_THEME_PALETTE = "rooms";
export const THEME_PALETTE_STORAGE_KEY = "agentes.themePalette";
export const THEME_PALETTES: Palette[] = [{ id: DEFAULT_THEME_PALETTE, name: "Tich Rooms", colors: {} }, ...catalog];

export function readThemePalette(value: string | null): string {
  return THEME_PALETTES.find(({ id }) => id === value)?.id ?? DEFAULT_THEME_PALETTE;
}

/** A palette with only one variant falls back to the Rooms colors in the other mode. */
export function paletteInMode(id: string, mode: ThemeMode): string | null {
  return catalog.find((palette) => palette.id === id)?.colors[mode] ? id : null;
}

export function paletteModeLabel(colors: Palette["colors"]) {
  if (colors.dark && !colors.light) return "shell.themePaletteDark";
  if (colors.light && !colors.dark) return "shell.themePaletteLight";
  return null;
}

/** The inline startup script needs only the base surface of each supported variant. */
export function paletteBootColors() {
  return Object.fromEntries(
    catalog.map(({ id, colors }) => [
      id,
      Object.fromEntries(Object.entries(colors).map(([mode, values]) => [mode, values.surface])),
    ]),
  );
}
