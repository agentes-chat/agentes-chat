const { withSettingsGradle } = require("expo/config-plugins");

// Opt in only for Wear jobs. Phone releases never configure or package this project.
module.exports = (config) =>
  withSettingsGradle(config, (mod) => {
    if (!mod.modResults.contents.includes("include ':wear'")) {
      mod.modResults.contents += `
if (providers.gradleProperty("withWear").isPresent()) {
  include ':wear'
  project(':wear').projectDir = file('../wear/bridge')
}
`;
    }
    return mod;
  });
