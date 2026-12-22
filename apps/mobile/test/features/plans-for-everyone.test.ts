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

test("a routine's page lists the Vault keys its commands use, each taken out on its own", () => {
  const screen = source("routines/RoutineScreen.tsx");
  expect(screen).toContain('t("routines.vaultKeys.title")');
  expect(screen).toContain("(r.ownActions ?? []).filter((a) => routineVaultKey(a) !== key)");
});
