import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { type HomeTeam, homeTeam, postPersonMessage } from "../src";
import { enableSvgRasterizer } from "../src/live/svg-raster";
import { addMember, type Fixture, setup } from "./fixtures";

/** What a phone's Home Screen widget reads of the person's agents (ADR 0307, addendum of 2026-12-30). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const { agentRuns, agents } = schema;

/** The owner asks @dev in #general, and its run is at work. */
async function ownerAsksDev() {
  const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev olha os bugs",
  });
  const now = new Date();
  await f.db
    .update(agentRuns)
    .set({ status: "running", startedAt: new Date(now.getTime() - 2 * 60_000), heartbeatAt: now })
    .where(eq(agentRuns.triggerMessageId, asked.id));
}

const read = (userId: string, have?: Iterable<string>) =>
  homeTeam(f.db, userId, {
    locale: "pt-BR",
    timeZone: "America/Sao_Paulo",
    width: 364,
    height: 170,
    have: new Set(have),
  });

test("an agent at work is on its roof, and one the person can't talk to is never told", async () => {
  f = await setup();
  const colleague = await addMember(f.db, f.org.id, "member", "bia");
  await ownerAsksDev();
  expect((await read(f.owner.id)).moments[0]).toMatchObject({ title: "Dev trabalhando", lines: 1 });
  expect((await read(colleague.id)).moments[0]?.title).toBe("Dev trabalhando");
  await f.db.update(agents).set({ audienceMode: "owner", ownerUserId: f.owner.id }).where(eq(agents.id, f.agent.id));
  expect((await read(colleague.id)).moments[0]?.title).toBe("Seu time aparece aqui");
  expect((await read(f.owner.id)).moments[0]?.title).toBe("Dev trabalhando");
});

test("a phone that keeps the pictures gets only the ones it lacks", async () => {
  f = await setup();
  await enableSvgRasterizer();
  await ownerAsksDev();
  const pictures = (t: HomeTeam) => [...Object.keys(t.scenes), ...Object.keys(t.faces)];
  const first = await read(f.owner.id);
  const drawn = new Set(first.moments.map((m) => m.scene));
  expect(new Set(Object.keys(first.scenes))).toEqual(drawn);
  const stood = Object.values(first.scenes).flatMap((s) => s.faces.map((face) => face.face));
  expect(stood.length).toBeGreaterThan(0);
  expect(new Set(Object.keys(first.faces))).toEqual(new Set(stood));

  const [lost = "", ...kept] = pictures(first);
  const again = await read(f.owner.id, kept);
  expect(again.moments.every((m) => drawn.has(m.scene))).toBe(true);
  expect(pictures(again)).toEqual([lost]);
});
