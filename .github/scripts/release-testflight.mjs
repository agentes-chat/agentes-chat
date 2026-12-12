import { apple, bundle, check, run } from "./release-http.mjs";
const fields = "isInternalGroup,hasAccessToAllBuilds,publicLinkEnabled";
const version = "0.1.26";
const target = "412";

function counts(groups) {
  const internal = groups.filter(g => g.attributes.isInternalGroup);
  const external = groups.filter(g => !g.attributes.isInternalGroup);
  return {
    internal: internal.length, automatic: internal.filter(g => g.attributes.hasAccessToAllBuilds).length,
    external: external.length, publicLinks: external.filter(g => g.attributes.publicLinkEnabled).length,
  };
}

async function build(app, number, versionName) {
  const query = "/v1/builds?filter[app]=" + app + "&filter[version]=" + number
    + "&filter[preReleaseVersion.platform]=IOS&filter[preReleaseVersion.version]=" + versionName
    + "&include=buildBetaDetail,preReleaseVersion,betaAppReviewSubmission,betaGroups,betaBuildLocalizations"
    + "&fields[betaGroups]=" + fields + "&fields[betaBuildLocalizations]=locale,whatsNew";
  const { data, included = [] } = await apple("TestFlight build", query);
  if (!data.length) {
    console.log("iOS", versionName, number, "not indexed yet");
    return null;
  }
  const related = type => included.filter(r => r.type === type);
  const release = related("preReleaseVersions")[0]?.attributes;
  check(data.length === 1 && data[0].attributes.version === number && release?.version === versionName
    && release.platform === "IOS", "Unexpected TestFlight version");
  const detail = related("buildBetaDetails")[0];
  const groups = related("betaGroups");
  const notes = related("betaBuildLocalizations");
  const review = related("betaAppReviewSubmissions")[0];
  const { buildAudienceType, processingState, expired } = data[0].attributes;
  console.log("iOS", versionName, number, JSON.stringify({
    buildAudienceType, processingState, expired,
    ...detail?.attributes, review: review?.attributes.betaReviewState, groups: counts(groups),
    locales: notes.map(n => n.attributes.locale),
  }));
  return { item: data[0], groups, detail, notes, review };
}

await run(async () => {
  const { data: apps } = await apple("iOS app", "/v1/apps?filter[bundleId]=" + bundle + "&fields[apps]=primaryLocale,bundleId");
  check(apps.length === 1 && apps[0].attributes.bundleId === bundle, "Wrong iOS app");
  const app = apps[0].id;
  const all = await apple("TestFlight groups", "/v1/betaGroups?filter[app]=" + app
    + "&fields[betaGroups]=" + fields + "&limit=200");
  check(!all.links?.next, "Incomplete TestFlight groups");
  console.log("TestFlight groups", JSON.stringify(counts(all.data)), "language", apps[0].attributes.primaryLocale);
  const current = await build(app, target, version);
  if (!current) await build(app, "381", "0.1.25");
});
