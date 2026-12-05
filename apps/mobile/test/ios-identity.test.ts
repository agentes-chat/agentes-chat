import { expect, test } from "bun:test";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

/** The config as `expo prebuild` reads it with these build settings (it reads them once, when loaded). */
function configWith(env: Record<string, string>) {
  const script = `const c = (await import("./app.config.ts")).default({ config: {} }); console.log(JSON.stringify({ name: c.name, ios: c.ios }));`;
  const run = Bun.spawnSync([process.execPath, "-e", script], {
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? "", APP_PLATFORM: "ios", ...env },
  });
  expect(run.exitCode).toBe(0);
  return JSON.parse(run.stdout.toString()) as { name: string; ios: { appleTeamId?: string } };
}

test("a build of one's own takes its name and team from the build settings", () => {
  const own = configWith({ APP_DISPLAY_NAME: "Example Chat", APPLE_TEAM_ID: "TEAM" });
  expect(own.name).toBe("Example Chat");
  expect(own.ios.appleTeamId).toBe("TEAM");
  expect(configWith({ APP_DISPLAY_NAME: "Example Chat", APP_VARIANT: "preview" }).name).toBe("Example Chat preview");
});

test("unset or blank, the build is named agentes, as it ships", () => {
  for (const env of [{}, { APP_DISPLAY_NAME: "" }]) {
    const app = configWith(env);
    expect(app.name).toBe("agentes");
    expect(app.ios.appleTeamId).toBeUndefined();
  }
});
