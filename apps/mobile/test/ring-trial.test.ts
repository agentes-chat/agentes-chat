import { expect, test } from "bun:test";

const { startsAlone } = require("../plugins/with-ring-trial") as { startsAlone: (swift: string) => string };

const DELEGATE = `    let factory = ExpoReactNativeFactory(delegate: delegate)
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)`;

test("a launch that draws nothing starts JavaScript, once, and a changed template stops the build", () => {
  const once = startsAlone(DELEGATE);
  expect(once.indexOf("connectedScenes.isEmpty")).toBeGreaterThan(0);
  expect(once.indexOf("initializeReactHost")).toBeLessThan(once.indexOf("return super.application"));
  expect(startsAlone(once)).toBe(once);
  expect(() => startsAlone("class AppDelegate {}")).toThrow("AppDelegate changed");
});
