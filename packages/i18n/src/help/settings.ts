import { serverText } from "../index";
import type { AppLocale } from "../locale";
import { SETTINGS_PAGES } from "../settings-map";
import type { HelpBlock } from "./types";

/** A page of Settings as a help page writes it: "Settings › Vault", its whole path kept on one line. */
export const settingsPlace = (locale: AppLocale, path: readonly string[]) =>
  ["settings.title", ...path].map((key) => serverText(locale, key)).join("\u00a0›\u00a0");

const lowerFirst = (locale: AppLocale, text: string) => text.charAt(0).toLocaleLowerCase(locale) + text.slice(1);

/**
 * Every page of Settings and what it is for, from the list itself (`SETTINGS_PAGES`): a team's on agentes.chat Cloud,
 * saying which are only there or on a server of one's own.
 */
export function settingsList(locale: AppLocale): HelpBlock {
  const own = serverText(locale, "hosting.own.name");
  const wide = locale === "ja" || locale === "zh-Hans";
  const colon = wide ? "：" : locale === "fr" ? " : " : ": ";
  const editions = { cloud: "agentes.chat Cloud", selfhost: lowerFirst(locale, own) };
  return {
    list: SETTINGS_PAGES.map((page) => {
      const only = page.edition && editions[page.edition];
      const there = page.selfhostPath && `${own}${colon}**${settingsPlace(locale, page.selfhostPath)}**.`;
      return [
        `**${settingsPlace(locale, page.path)}**`,
        only ? (wide ? `（${only}）` : ` (${only})`) : "",
        page.hint ? `${colon}${serverText(locale, page.hint)}` : "",
        there ? (wide ? there.replace(/\.$/, "。") : ` ${there}`) : "",
      ].join("");
    }),
  };
}
