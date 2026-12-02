import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { GITHUB_APP_TOKEN } from "@agenteschat/adapters/machine-protocol";

export const GH_TOKEN_NAMES = ["GH_TOKEN", "GITHUB_TOKEN"] as const;

export function ownGhConfigDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  if (env.GH_CONFIG_DIR) return env.GH_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return path.join(env.XDG_CONFIG_HOME, "gh");
  const appData = env.APPDATA ?? env.AppData;
  if (platform === "win32" && appData) return path.win32.join(appData, "GitHub CLI");
  return path.join(home, ".config", "gh");
}

export function ownGhSignIn(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): boolean {
  if (GH_TOKEN_NAMES.some((name) => env[name])) return true;
  try {
    return /^github\.com:/m.test(readFileSync(path.join(ownGhConfigDir(env, platform, home), "hosts.yml"), "utf8"));
  } catch {
    return false;
  }
}

const GH_CONFIG = 'version: "1"\ngit_protocol: https\nprompt: disabled\n';

const ghHosts = (token: string) =>
  [
    "github.com:",
    "    users:",
    "        x-access-token:",
    `            oauth_token: "${token}"`,
    "    git_protocol: https",
    `    oauth_token: "${token}"`,
    "    user: x-access-token",
    "",
  ].join("\n");

function writePrivate(file: string, text: string) {
  const next = `${file}.new`;
  writeFileSync(next, text, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, file);
}

export function ghSignInEnv(dir: string, token: string): Record<string, string> | null {
  if (!GITHUB_APP_TOKEN.test(token)) return null;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    writePrivate(path.join(dir, "config.yml"), GH_CONFIG);
    writePrivate(path.join(dir, "hosts.yml"), ghHosts(token));
  } catch {
    return null;
  }
  return { GH_CONFIG_DIR: dir, GH_TOKEN: "", GITHUB_TOKEN: "", GH_PROMPT_DISABLED: "1" };
}
