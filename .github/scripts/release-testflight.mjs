import { apple, bundle, check, run } from "./release-http.mjs";

const fields = "isInternalGroup,hasAccessToAllBuilds,publicLinkEnabled";
const version = "0.1.26";
const target = "412";

function counts(groups) {
  const internal = groups.filter((g) => g.attributes.isInternalGroup);
  const external = groups.filter((g) => !g.attributes.isInternalGroup);
  return {
    internal: internal.length,
    automatic: internal.filter((g) => g.attributes.hasAccessToAllBuilds).length,
    external: external.length,
    publicLinks: external.filter((g) => g.attributes.publicLinkEnabled).length,
  };
}

async function build(app, number, versionName) {
  const expand =
    "include=buildBetaDetail,preReleaseVersion,betaAppReviewSubmission,betaGroups,betaBuildLocalizations" +
    "&fields[betaGroups]=" +
    fields +
    "&fields[betaBuildLocalizations]=locale,whatsNew";
  const select = `filter[app]=${app}&filter[version]=${number}`;
  const pinned = `filter[preReleaseVersion.platform]=IOS&filter[preReleaseVersion.version]=${versionName}`;
  let { data, included = [] } = await apple("TestFlight build", `/v1/builds?${select}&${pinned}&${expand}`);
  if (!data.length) {
    console.log("iOS", versionName, number, "checking the upload receipt");
    const fallback = await apple("Find by build number", `/v1/builds?${select}&${expand}`);
    if (fallback.data.length) {
      data = fallback.data;
      included = fallback.included || [];
    } else {
      const receipt = await apple(
        "Upload receipt",
        `/v1/apps/${app}/buildUploads?filter[cfBundleVersion]=${number}&filter[platform]=IOS&include=build`,
      );
      const uploads = receipt.data.filter((u) => u.attributes.cfBundleVersion === number);
      check(uploads.length === 1, "Waiting for a unique Apple upload");
      const { attributes, relationships } = uploads[0];
      const errors = (attributes.state.errors || []).map((e) =>
        /^[-A-Z0-9_.]{1,60}$/.test(e.code) ? e.code : "UNKNOWN",
      );
      console.log(
        "iOS upload",
        attributes.platform,
        attributes.cfBundleShortVersionString,
        number,
        attributes.state.state,
        errors.join(","),
      );
      check(
        attributes.cfBundleShortVersionString === versionName && attributes.platform === "IOS",
        "Unexpected upload",
      );
      check(attributes.state.state !== "FAILED", "Apple rejected the upload");
      const id = relationships?.build?.data?.id;
      if (!id) return null;
      const exact = await apple("iOS build details", `/v1/builds/${id}?${expand}`);
      check(exact.data.id === id, "Unexpected linked build");
      data = [exact.data];
      included = exact.included || [];
    }
  }
  const related = (type) => included.filter((r) => r.type === type);
  const release = related("preReleaseVersions")[0]?.attributes;
  check(
    data.length === 1 &&
      data[0].attributes.version === number &&
      release?.version === versionName &&
      release.platform === "IOS",
    "Unexpected TestFlight version",
  );
  const detail = related("buildBetaDetails")[0];
  const groups = related("betaGroups");
  const notes = related("betaBuildLocalizations");
  const review = related("betaAppReviewSubmissions")[0];
  const { buildAudienceType, processingState, expired } = data[0].attributes;
  console.log(
    "iOS",
    versionName,
    number,
    JSON.stringify({
      buildAudienceType,
      processingState,
      expired,
      ...detail?.attributes,
      review: review?.attributes.betaReviewState,
      groups: counts(groups),
      locales: notes.map((n) => n.attributes.locale),
    }),
  );
  return { item: data[0], groups, detail, notes, review };
}

const buildLink = (id) => ({ build: { data: { type: "builds", id } } });
const tests = {
  "en-US":
    "Open a long conversation, return to the chat list and reopen it. Check that the chat opens at the right message. Try swiping back, opening and dismissing photos, and pressing and holding a file to download or share it. Please report any jumps in the conversation or delays during transitions.",
  "pt-BR":
    "Abra uma conversa longa, volte à lista e abra a conversa de novo. Confira se ela abre na mensagem certa. Teste o gesto de voltar, abra e feche fotos e toque e segure um arquivo para baixar ou compartilhar. Avise se a conversa pular ou se perceber atrasos nas transições.",
};

async function notesFor(current) {
  for (const [locale, whatsNew] of Object.entries(tests)) {
    const prior = current.notes.find((note) => note.attributes.locale === locale);
    if (prior?.attributes.whatsNew?.trim()) continue;
    if (prior) {
      const data = { type: "betaBuildLocalizations", id: prior.id, attributes: { whatsNew } };
      await apple("Update test notes", `/v1/betaBuildLocalizations/${prior.id}`, "PATCH", { data });
    } else {
      const data = {
        type: "betaBuildLocalizations",
        attributes: { locale, whatsNew },
        relationships: buildLink(current.item.id),
      };
      await apple("Create test notes", "/v1/betaBuildLocalizations", "POST", { data });
    }
    console.log("Updated TestFlight notes", locale);
  }
}

async function send(app, groups, current) {
  check(
    current?.item.attributes.processingState === "VALID" &&
      !current.item.attributes.expired &&
      current.item.attributes.buildAudienceType === "APP_STORE_ELIGIBLE",
    "Waiting for a valid public TestFlight build",
  );
  const normal = groups.filter((g) => g.attributes.isInternalGroup);
  const linked = groups.filter((g) => !g.attributes.isInternalGroup && g.attributes.publicLinkEnabled);
  check(
    normal.length === 1 && normal[0].attributes.hasAccessToAllBuilds && linked.length === 1 && groups.length === 2,
    "Unexpected tester groups",
  );
  const id = current.item.id;
  check(
    current.detail && current.detail.attributes.internalBuildState === "IN_BETA_TESTING",
    "Waiting for the internal group",
  );
  check(
    current.groups.some((g) => g.id === normal[0].id),
    "Waiting for internal assignment",
  );
  console.log("Confirmed internal testing for 412");
  const assigned = (state) => state.groups.some((g) => g.id === linked[0].id);
  const external = (state) => state.detail?.attributes.externalBuildState;
  const allowed = [
    "READY_FOR_BETA_SUBMISSION",
    "READY_FOR_BETA_TESTING",
    "WAITING_FOR_BETA_REVIEW",
    "IN_BETA_REVIEW",
    "BETA_APPROVED",
    "IN_BETA_TESTING",
  ];
  check(allowed.includes(external(current)), "Unexpected public beta state");
  if (["READY_FOR_BETA_SUBMISSION", "READY_FOR_BETA_TESTING"].includes(external(current)) && !current.review) {
    await notesFor(current);
  }
  if (current.detail.attributes.autoNotifyEnabled !== true && external(current) !== "IN_BETA_TESTING") {
    const data = { type: "buildBetaDetails", id: current.detail.id, attributes: { autoNotifyEnabled: true } };
    await apple("Enable TestFlight delivery", `/v1/buildBetaDetails/${data.id}`, "PATCH", { data });
  }
  if (!assigned(current)) {
    await apple("Attach to public TestFlight group", `/v1/betaGroups/${linked[0].id}/relationships/builds`, "POST", {
      data: [{ type: "builds", id }],
    });
    console.log("Updated public group with build 412");
  }
  const fresh = await build(app, target, version);
  check(fresh?.item.id === id && assigned(fresh), "Waiting for public group assignment");
  if (external(fresh) === "READY_FOR_BETA_SUBMISSION" && !fresh.review) {
    const data = { type: "betaAppReviewSubmissions", relationships: buildLink(id) };
    const submission = await apple("Submit for beta review", "/v1/betaAppReviewSubmissions", "POST", { data });
    console.log("Submitted for TestFlight beta review", submission.data?.attributes?.betaReviewState);
  } else if (
    ["READY_FOR_BETA_TESTING", "BETA_APPROVED"].includes(external(fresh)) &&
    (!fresh.review || fresh.review.attributes.betaReviewState === "APPROVED")
  ) {
    const data = { type: "buildBetaNotifications", relationships: buildLink(id) };
    await apple("Start public beta testing", "/v1/buildBetaNotifications", "POST", { data });
    console.log("Submitted TestFlight notification for approved build");
  } else {
    check(
      ["IN_BETA_TESTING", "IN_BETA_REVIEW", "WAITING_FOR_BETA_REVIEW"].includes(external(fresh)) ||
        ["WAITING_FOR_REVIEW", "IN_REVIEW"].includes(fresh.review?.attributes.betaReviewState),
      "Unexpected beta review state",
    );
  }
  await build(app, target, version);
}

await run(async () => {
  const { data: apps } = await apple(
    "iOS app",
    `/v1/apps?filter[bundleId]=${bundle}&fields[apps]=primaryLocale,bundleId`,
  );
  check(apps.length === 1 && apps[0].attributes.bundleId === bundle, "Wrong iOS app");
  const app = apps[0].id;
  const all = await apple(
    "TestFlight groups",
    `/v1/betaGroups?filter[app]=${app}&fields[betaGroups]=${fields}&limit=200`,
  );
  check(!all.links?.next, "Incomplete TestFlight groups");
  console.log("TestFlight groups", JSON.stringify(counts(all.data)), "language", apps[0].attributes.primaryLocale);
  const current = await build(app, target, version);
  if (process.env.MODE === "testflight-412") await send(app, all.data, current);
  else check(process.env.MODE === "inspect", "Unknown testing action");
});
