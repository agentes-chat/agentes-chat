import { describe, expect, test } from "bun:test";

interface AppExtension {
  targetName: string;
  bundleIdentifier: string;
  parentBundleIdentifier?: string;
  entitlements?: Record<string, unknown>;
}
interface Config {
  ios?: { bundleIdentifier?: string };
  extra?: { eas?: { build?: { experimental?: { ios?: { appExtensions?: AppExtension[] } } } } };
}

// The config plugin is plain CommonJS (expo prebuild loads it); its pure parts are tested here.
const { withWatchEas } = require("../plugins/with-watch-app") as { withWatchEas: (config: Config) => Config };
const { withNotificationServiceEas } = require("../plugins/with-notification-service") as {
  withNotificationServiceEas: (config: Config) => Config;
};

const extensionsOf = (config: Config) => config.extra?.eas?.build?.experimental?.ios?.appExtensions ?? [];

describe("the watch targets in EAS's app extensions", () => {
  test("lists the watch app under the iPhone app and its complications under the watch app", () => {
    const config = withWatchEas({ ios: { bundleIdentifier: "co.example.app.preview" } });
    expect(extensionsOf(config)).toEqual([
      {
        targetName: "AgentesWatch",
        bundleIdentifier: "co.example.app.preview.watchkitapp",
        parentBundleIdentifier: "co.example.app.preview",
        entitlements: {},
      },
      {
        targetName: "AgentesWatchWidgets",
        bundleIdentifier: "co.example.app.preview.watchkitapp.widgets",
        parentBundleIdentifier: "co.example.app.preview.watchkitapp",
        entitlements: {},
      },
    ]);
  });

  test("keeps the extensions other plugins listed and adds each watch target once", () => {
    const share = { targetName: "ShareExtension", bundleIdentifier: "chat.agentes.app.share-extension" };
    const config = withWatchEas(
      withWatchEas({
        ios: { bundleIdentifier: "chat.agentes.app" },
        extra: { eas: { build: { experimental: { ios: { appExtensions: [share] } } } } },
      }),
    );
    expect(extensionsOf(config).map((e) => e.targetName)).toEqual([
      "ShareExtension",
      "AgentesWatch",
      "AgentesWatchWidgets",
    ]);
  });
});

describe("the notification service extension in EAS's app extensions", () => {
  test("lists it under the app with the app group, so EAS signs it with a profile of its own", () => {
    const config = withNotificationServiceEas({ ios: { bundleIdentifier: "co.example.app.preview" } });
    expect(extensionsOf(config)).toEqual([
      {
        targetName: "NotificationService",
        bundleIdentifier: "co.example.app.preview.NotificationService",
        entitlements: { "com.apple.security.application-groups": ["group.co.example.app.preview"] },
      },
    ]);
  });

  test("sits next to the watch targets and is added once", () => {
    const config = withNotificationServiceEas(
      withNotificationServiceEas(withWatchEas({ ios: { bundleIdentifier: "chat.agentes.app" } })),
    );
    expect(extensionsOf(config).map((e) => e.targetName)).toEqual([
      "AgentesWatch",
      "AgentesWatchWidgets",
      "NotificationService",
    ]);
  });
});
