import { check, publisher, run } from "./release-http.mjs";

const versionCode = 119;

async function status(play, track) {
  const { releases = [] } = await play(`Get ${track}`, `/tracks/${track}/releases`);
  const summary = releases.map((item) => ({
    state: item.releaseLifecycleState?.replace("RELEASE_LIFECYCLE_STATE_", ""),
    versions: item.activeArtifacts?.map((a) => a.versionCode) || [],
  }));
  console.log("Play", track, JSON.stringify(summary));
  return summary;
}

const notes = {
  "pt-BR":
    "As conversas abrem mais rápido e a lista de chats responde melhor às atualizações. Melhoramos as transições, a visualização de fotos e os avatares de grupos. Toque e segure um arquivo no chat para ver as opções de baixar e compartilhar.",
  "en-US":
    "Chats open faster and the conversation list responds more quickly to updates. We improved transitions, the photo viewer and group avatars. Press and hold a file in a conversation to download or share it.",
};

const contains = (release, code) => release.versionCodes?.includes(String(code));
const hasTarget = (rows) => rows.some((item) => item.versions.includes(versionCode) && item.state === "PUBLISHED");

async function release(play, track, states) {
  const digest = process.env.BUNDLE_SHA256;
  check(/^[a-f0-9]{64}$/.test(digest), "Missing signed bundle checksum");
  const previous = states[track].find((item) => item.versions.includes(versionCode));
  if (previous && ["PUBLISHED", "IN_REVIEW", "APPROVED_NOT_PUBLISHED"].includes(previous.state)) {
    console.log("Already submitted", track, previous.state);
    return;
  }
  for (const releases of Object.values(states)) {
    check(
      releases.every((item) => item.versions.every((code) => Number(code) <= versionCode)),
      "A new Android version is present",
    );
    check(
      releases.every(
        (item) => item.state === "PUBLISHED" || (item.state === "DRAFT" && item.versions.includes(versionCode)),
      ),
      "An existing release needs attention before submitting this version",
    );
  }
  if (track === "production") check(hasTarget(states.internal), "Waiting for the internal Android release");

  const { id } = await play("Create Play edit", "/edits", "POST", {});
  check(id && /^[a-zA-Z0-9_-]+$/.test(id), "Unexpected edit ID");
  const root = `/edits/${id}`;
  let committed = false;
  try {
    const { bundles = [] } = await play("List Play bundles", `${root}/bundles`);
    const bundle = bundles.find((b) => Number(b.versionCode) === versionCode);
    check(bundle?.sha256?.toLowerCase() === digest, "Bundle does not match the signed 119 artifact");
    console.log("Verified Play bundle 119 against the signed GitHub artifact");
    const internal = await play("Read internal track", `${root}/tracks/internal`);
    const prod = await play("Read production track", `${root}/tracks/production`);
    check(internal.track === "internal" && prod.track === "production", "Unexpected Play tracks");
    const match = internal.releases?.filter((rel) => contains(rel, versionCode)) || [];
    check(match.length === 1 && match[0].versionCodes.length === 1, "Missing source release");
    if (track === "production") check(match[0].status === "completed", "Waiting for the internal release");
    for (const source of [internal, prod]) {
      for (const rel of source.releases ?? []) {
        const current = contains(rel, versionCode);
        check(
          rel.versionCodes?.length === 1 && Number(rel.versionCodes[0]) <= versionCode,
          "Unexpected version mix on Play",
        );
        check(
          rel.status === "completed" || (rel.status === "draft" && current),
          "An unrelated draft or partial rollout exists",
        );
      }
    }
    const active = (track === "internal" ? internal : prod).releases?.find((rel) => contains(rel, versionCode));
    if (active?.status === "completed") {
      console.log("Already committed", track, versionCode);
      return;
    }
    const { listings = [] } = await play("Check listing languages", `${root}/listings`);
    const languages = new Set(listings.map((l) => l.language));
    const releaseNotes = Object.entries(notes)
      .filter(([language]) => languages.has(language))
      .map(([language, text]) => ({ language, text }));
    const update = { name: "0.1.26 (119)", status: "completed", versionCodes: [String(versionCode)] };
    if (releaseNotes.length) update.releaseNotes = releaseNotes;
    const recorded = await play(`Set ${track}`, `${root}/tracks/${track}`, "PUT", { track, releases: [update] });
    check(
      recorded.track === track &&
        recorded.releases?.length === 1 &&
        recorded.releases[0].status === "completed" &&
        recorded.releases[0].versionCodes.length === 1 &&
        contains(recorded.releases[0], versionCode),
      "Unexpected Play release response",
    );
    const verified = await play(`Validate ${track}`, `${root}:validate`, "POST");
    check(verified.id === id, "Unexpected validated edit");
    console.log("Validated", track, versionCode);
    const result = await play(`Commit ${track}`, `${root}:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW`, "POST");
    committed = true;
    check(result.id === id, "Unexpected committed edit");
    console.log("Submitted", track, versionCode);
  } finally {
    if (!committed) await play("Discard incomplete edit", root, "DELETE").catch(() => {});
  }
  await status(play, track);
}

await run(async () => {
  const play = await publisher();
  const stages = { internal: await status(play, "internal"), production: await status(play, "production") };
  if (process.env.MODE === "inspect") return;
  const track = { "internal-119": "internal", "production-119": "production" }[process.env.MODE];
  check(track === "internal" || track === "production", "Unknown Play action");
  await release(play, track, stages);
});
