import { SearchSelect } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useTheme } from "@/lib/theme";
import { DEFAULT_THEME_PALETTE, paletteModeLabel, THEME_PALETTES } from "@/lib/theme-palettes";

export function ThemePaletteSelect() {
  const { t } = useTranslation();
  const { palette, setPalette } = useTheme();
  const options = THEME_PALETTES.map(({ id, name, colors }) => {
    const mode = paletteModeLabel(colors);
    return {
      value: id,
      label: id === DEFAULT_THEME_PALETTE ? t("shell.themePaletteDefault") : name,
      description: mode ? t(mode) : undefined,
    };
  });
  return (
    <SearchSelect
      value={palette}
      onValueChange={setPalette}
      options={options}
      className="ac-select--sm"
      aria-label={t("shell.themePalette")}
      labels={{
        search: t("shell.themePaletteSearch"),
        searchPlaceholder: t("shell.themePaletteSearch"),
        list: t("shell.themePalette"),
        noResults: t("shell.themePaletteEmpty"),
      }}
    />
  );
}
