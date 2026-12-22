import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { notificationHref } from "../../src/features/links/logic";

/*
 * The phone's side of plans that serve the whole workspace (ADR 0059 §3, amended 2026-11-12), a Vault key a routine
 * may use (ADR 0144 §2) and a new address on the same account: the same choices as the web.
 */

const source = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");

test("a plan that serves more people opens IA e uso on the accounts, where its owner changes whom it serves", () => {
  expect(notificationHref({ kind: "plan_serves", source: { accountId: "a1" } })).toBe("/ai-accounts");
});

test("Conta › E-mail: the code sent to the current address, then a link to the new one keeps the same account", () => {
  const page = source("me/AccountPage.tsx");
  expect(page).toContain('onPress={() => router.push("/me/email")}');
  // The app's one door (ADR 0088 §2, addendum 2026-11-13), never Better Auth's change-email.
  expect(page).toContain("api.account.changeEmail(withCode ? { newEmail, code } : { newEmail })");
  expect(page).not.toContain("authClient().changeEmail");
  expect(page).toContain('textContentType="oneTimeCode"');
  // Resend, with its countdown on a clock of its own (only the button repaints each second).
  expect(page).toContain("<ResendCode resendAt={sent.resendAt} disabled={sending} onPress={() => void ask(false)} />");
  expect(source("settings/parts.tsx")).toContain('t("proof.resendIn", { time: formatTimeLeft(left) })');
  // Can't open that inbox: the same dialog on the website, where a sign-in again stands in for the code.
  expect(page).toContain('label={t("shell.email.cantOpen")}');
  expect(page).toContain("/settings/account?account=email`)");
  // An address never confirmed gets no code (`reauth.sign_in`): the same way on, with no code sent first.
  expect(page).toContain("if (errorCode(e) === REAUTH_SIGN_IN) setCantOpen(true);");
  expect(page).not.toContain("{sent && cantOpen ? (");
});

test("a routine's page lists the Vault keys its commands use, each taken out on its own", () => {
  const screen = source("routines/RoutineScreen.tsx");
  expect(screen).toContain('t("routines.vaultKeys.title")');
  expect(screen).toContain("(r.ownActions ?? []).filter((a) => routineVaultKey(a) !== key)");
});
