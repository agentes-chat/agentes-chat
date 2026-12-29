import type { TFunction } from "i18next";
import { regionName } from "../api/agent-proxies";
import type { RecentSignIn, SignInMethod, SignInProvider } from "../api/types";
import { capitalize, dayAndTime } from "./format";
import { osName } from "./machines";

/** How each sign-in provider writes its own name. */
export const SIGN_IN_NAMES: Record<SignInProvider, string> = { google: "Google", github: "GitHub", apple: "Apple" };

/** A provider's line under its name in Sua conta: linked (as @login for GitHub) or not. */
export const signInStatus = (t: TFunction, p: SignInMethod) =>
  !p.linked ? t("signIns.notLinked") : p.login ? t("signIns.linkedAs", { login: p.login }) : t("signIns.linked");

/** Your account's `?account=` that opens the recent sign-ins (mirrored in packages/engine access-records.ts). */
export const RECENT_SIGN_INS_OPEN = "sign-ins";

/** What signed in: "Chrome · Windows", "agentes app · iOS", "Desktop app · macOS". */
export function signInProgram(t: TFunction, s: Pick<RecentSignIn, "client" | "program" | "os">): string {
  const name =
    s.client === "phone"
      ? t("notifications.newSignIn.app")
      : s.client === "desktop"
        ? t("signIns.recent.desktop")
        : s.program && capitalize(s.program);
  return [name, s.os && osName(t, s.os)].filter(Boolean).join(" · ") || t("signIns.recent.unknown");
}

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

/** The line under it: when and how, "yesterday 18:02 · Password". */
export const signInWhen = (t: TFunction, locale: string, s: RecentSignIn) =>
  [dayAndTime(t, locale, s.at), signInWay(t, s.way)].filter(Boolean).join(" · ");

/** The next: from where, "Portugal · 198.51.100.9"; empty when neither is known. */
export const signInPlace = (locale: string, s: RecentSignIn) =>
  [s.country && regionName(locale, s.country), s.address].filter(Boolean).join(" · ");
