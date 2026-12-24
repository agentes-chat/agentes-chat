const { withAppDelegate } = require("expo/config-plugins");

/**
 * Starts JavaScript on a launch that draws nothing. Expo starts React Native from the scene delegate, and a call push
 * that launches a closed app behind a locked screen may bring no scene: Answer would then wait for JavaScript that never
 * comes. A second after such a launch the app delegate starts it alone; the scene, if one comes later, draws into it.
 */
const AFTER = "return super.application(application, didFinishLaunchingWithOptions: launchOptions)";
const START = `DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
      guard UIApplication.shared.connectedScenes.isEmpty else { return }
      factory.rootViewFactory.initializeReactHost(
        launchOptions: nil,
        bundleConfiguration: factory.bundleConfiguration,
        devMenuConfiguration: factory.devMenuConfiguration ?? RCTDevMenuConfiguration.default()
      )
    }
    `;

const startsAlone = (swift) => {
  if (swift.includes("initializeReactHost")) return swift;
  if (!swift.includes(AFTER) || !swift.includes("let factory = ")) {
    throw new Error("with-ring-trial: Expo's AppDelegate changed, JavaScript would not start behind a locked screen");
  }
  return swift.replace(AFTER, START + AFTER);
};

module.exports = (config) =>
  withAppDelegate(config, (c) => {
    c.modResults.contents = startsAlone(c.modResults.contents);
    return c;
  });
module.exports.startsAlone = startsAlone;
