import type { TFunction } from "i18next";
import type { RecentSignIn, SignInMethod, SignInProvider } from "../api/types";
import { capitalize, dayAndTime, dayLabel, formatTime } from "./format";
import { osName } from "./machines";

/** How each sign-in provider writes its own name. */
export const SIGN_IN_NAMES: Record<SignInProvider, string> = { google: "Google", github: "GitHub", apple: "Apple" };

/** A provider's line under its name in Sua conta: linked (as @login for GitHub) or not. */
export const signInStatus = (t: TFunction, p: SignInMethod) =>
  !p.linked ? t("signIns.notLinked") : p.login ? t("signIns.linkedAs", { login: p.login }) : t("signIns.linked");

/** What signed in, its name and its system apart; one of the two where it said only that. */
function programParts(t: TFunction, s: Pick<RecentSignIn, "client" | "program" | "os">): string[] {
  const name =
    s.client === "phone"
      ? t("notifications.newSignIn.app")
      : s.client === "desktop"
        ? t("signIns.recent.desktop")
        : s.program && capitalize(s.program);
  const parts = [name, s.os && osName(t, s.os)].filter((part) => !!part) as string[];
  return parts.length ? parts : [t("signIns.recent.unknown")];
}

/** What signed in: "Chrome · Windows", "agentes app · iOS", "Desktop app · macOS". */
export const signInProgram = (t: TFunction, s: RecentSignIn) => programParts(t, s).join(" · ");

/** How a sign-in was proven; null for one this build or its server has no word for. */
function signInWay(t: TFunction, way: string | null): string | null {
  switch (way) {
    case "google":
    case "github":
    case "apple":
      return SIGN_IN_NAMES[way];
    case "password":
    case "email_code":
    case "second_step":
    case "device":
    case "owner":
      return t(`signIns.recent.way.${way}`);
    case "recovery_code":
      return t("twoStep.signIn.recoveryLabel");
    default:
      return null;
  }
}

/** Longest address shown whole: any IPv4, and an IPv6 written short. */
const ADDRESS_MAX = 15;

/** An address in a row's one line: a long IPv6 keeps its network's start and its end, "2001:db8:…:a4b6". */
export function shortAddress(address: string): string {
  if (address.length <= ADDRESS_MAX || !address.includes(":")) return address;
  const groups = address.split(":");
  return `${groups.slice(0, 2).join(":")}:…:${groups.at(-1)}`;
}

/**
 * A sign-in in one line. `words`: what it was and how, the most telling first, so a narrow row drops them from the end.
 * `icon`: the kind of device, which says it where the system's name has no room.
 */
export const signInLine = (t: TFunction, locale: string, s: RecentSignIn) => ({
  icon: s.client === "phone" || s.os === "iOS" || s.os === "Android" ? ("phone" as const) : ("computer" as const),
  words: [...programParts(t, s), signInWay(t, s.way)].filter((part) => !!part) as string[],
  day: dayLabel(t, locale, s.at),
  time: formatTime(locale, s.at),
  address: s.address && shortAddress(s.address),
});

/** Its detail, whole: when and how, "Yesterday · 18:02 · Password". */
export const signInWhen = (t: TFunction, locale: string, s: RecentSignIn) =>
  [dayAndTime(t, locale, s.at), signInWay(t, s.way)].filter(Boolean).join(" · ");

/** And from where, "Portugal · 198.51.100.9"; empty when neither is known. */
export const signInPlace = (s: RecentSignIn) => [s.countryName, s.address].filter(Boolean).join(" · ");
