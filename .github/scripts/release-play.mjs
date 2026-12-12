import { check, publisher, run } from "./release-http.mjs";
const versionCode = 119;

async function status(play, track) {
  const { releases = [] } = await play("Get " + track, "/tracks/" + track + "/releases");
  const summary = releases.map(item => ({
    state: item.releaseLifecycleState?.replace("RELEASE_LIFECYCLE_STATE_", ""),
    versions: item.activeArtifacts?.map(a => a.versionCode) || [],
  }));
  console.log("Play", track, JSON.stringify(summary));
  return summary;
}

await run(async () => {
  const play = await publisher();
  for (const track of ["internal", "production"]) {
    const releases = await status(play, track);
    const current = releases.find(rel => rel.versions.includes(versionCode));
    if (current) check(current.state, "Missing track state");
  }
});
