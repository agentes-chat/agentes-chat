import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { phone, press, pressable, show, words } from "./render";

const { Platform } = await import("react-native");
const { CommandBlock } = await import("../src/features/settings/parts");

test.each([
  ["ios", "26.0", true],
  ["android", 32, true],
  ["android", 33, false],
] as const)("%s %p: the app says a text was copied only where the system doesn't", async (os, version, says) => {
  const before = { OS: Platform.OS, Version: Platform.Version };
  Object.assign(Platform, { OS: os, Version: version });
  // The system is read once, as the module loads.
  const fresh = `../src/features/shared/parts.tsx?${os}-${version}`;
  const { copyText } = (await import(fresh)) as typeof import("../src/features/shared/parts");
  Object.assign(Platform, before);
  let said = false;
  phone.copied = [];
  expect(await copyText("made-up", { confirm: () => (said = true) })).toBe(true);
  expect(said).toBe(says);
  expect(phone.copied).toEqual(["made-up"]);
});

test("a token to copy is kept out of the system's preview of the copy, and its button says so only once copied", async () => {
  await show(<CommandBlock command="made-up-token" copiedTitle="Token copied." sensitive />);
  await press("Copy");
  expect(phone.copied).toEqual([{ secret: "made-up-token" }]);
  expect(words()).toContain("Token copied.");
  expect(pressable("Copied")).not.toBeNull();
  await show(<CommandBlock command="agentes update" />);
  await press("Copy");
  expect(phone.copied).toEqual(["agentes update"]);
  expect(words()).toContain("Command copied.");
  await show(<CommandBlock command="agentes update" />);
  phone.refusesCopy = true;
  await press("Copy");
  expect(words()).not.toContain("copied");
  expect(pressable("Copied")).toBeNull();
});

test("every token or secret on screen to be copied says it is one", () => {
  const src = join(import.meta.dir, "../src");
  const plain: string[] = [];
  let secrets = 0;
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".tsx")) continue;
    for (const [block] of readFileSync(join(src, file), "utf8").matchAll(/<CommandBlock\b[\s\S]*?\/>/g)) {
      const [, command = ""] = /command=\{([\s\S]*?)\}\s*(?:copiedTitle|sensitive|\/>)/.exec(block) ?? [];
      if (!/token|secret|pairing/i.test(command)) continue;
      secrets++;
      if (!/\ssensitive(?!=\{false\})/.test(block)) plain.push(`${file}: ${command}`);
    }
  }
  expect(plain).toEqual([]);
  expect(secrets).toBeGreaterThan(3);
});
