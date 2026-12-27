import { afterEach, expect, test } from "bun:test";
import type { TeamKnows } from "@agenteschat/engine";
import { browserFixture, read } from "./browser-fixture";
import type { TestServer } from "./harness";

let t: TestServer;
afterEach(async () => {
  await t.close();
});

test("beside a page the panel shows what the workspace says of it, as its owner may read it", async () => {
  const fixture = await browserFixture();
  ({ t } = fixture);
  const { owner, api, channelId, extension, say } = fixture;
  const page = { url: "https://crm.example.com/deals/7?token=secret", title: "Padaria Modelo · CRM" };
  const knows = async (about: object = page) =>
    (await read<{ items: TeamKnows[] }>(await extension("page", about))).items;
  expect(await knows()).toEqual([]);

  const post = (body: string) => owner(`${api}/channels/${channelId}/messages`, { json: { body } });
  await post("They asked for [three payments](https://crm.example.com/deals/7?tab=notes).");
  await post("Another deal: https://crm.example.com/deals/70");
  await post("https://crm.example.com/deals/7");
  await owner(`${api}/issues`, { json: { title: "Agree on a date with padaria modelo", dueDate: "2027-01-08" } });
  // What they told this browser's agent is in the panel already.
  await say("Look at https://crm.example.com/deals/7");
  await t.drain();

  const items = await knows();
  // What each link carries goes along, so the browser tells two pages of one address apart without saying its own.
  expect(items.map((i) => [i.kind, i.title, i.due, i.links])).toEqual([
    ["message", "They asked for three payments.", null, ["tab=notes"]],
    ["issue", "Agree on a date with padaria modelo", "2027-01-08", []],
  ]);
  expect(items[0]).toMatchObject({ mine: true, by: "ada", path: expect.stringContaining(`/c/${channelId}?m=`) });
  // Nothing close to a page is shown for it: a name that says little, or a page nobody named.
  expect(await knows({ url: "https://crm.example.com/", title: "CRM" })).toEqual([]);
  expect(await knows({ url: "https://crm.example.com/deals/8", title: "Padaria Modela · CRM" })).toEqual([]);
});
