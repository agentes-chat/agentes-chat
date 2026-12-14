import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { ChannelOverviewRow } from "../src/api/types";
import {
  CHANNEL_OVERVIEW_FILTERS,
  channelOverviewActions,
  channelOverviewCounts,
  channelOverviewFacts,
  channelOverviewFiltered,
  channelOverviewKind,
  filterChannelOverview,
} from "../src/lib/channel-overview";

/* Settings › Channels (ADR 0309): its filters, facts and the actions each row offers. */

const row = (over: Partial<ChannelOverviewRow>): ChannelOverviewRow => ({
  id: "c-1",
  name: "general",
  topic: "",
  layout: "chat",
  voice: false,
  visibility: "public",
  audienceRoles: 0,
  sector: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  archivedAt: null,
  isMember: true,
  inside: true,
  people: 3,
  agents: 1,
  apps: [],
  lastActivityAt: "2026-12-14T09:00:00.000Z",
  ...over,
});

const rows = [
  row({}),
  row({
    id: "c-2",
    name: "diseno",
    topic: "Diseño del producto",
    layout: "forum",
    sector: { id: "s", name: "Ventas" },
  }),
  row({
    id: "c-3",
    name: "ops-alerts",
    layout: "alerts",
    visibility: "private",
    apps: [{ id: "a", name: "Monitor", color: "teal", canPost: true }],
  }),
  row({ id: "c-4", name: "standup", voice: true }),
  row({
    id: "c-5",
    name: "board",
    visibility: "private",
    inside: false,
    isMember: false,
    people: null,
    agents: null,
    apps: null,
    lastActivityAt: null,
  }),
  row({ id: "c-6", name: "old", archivedAt: "2026-12-10T10:00:00.000Z" }),
];
const ids = (list: ChannelOverviewRow[]) => list.map((c) => c.id);
const t = ((key: string, o?: Record<string, unknown>) => (o ? `${key}:${JSON.stringify(o)}` : key)) as TFunction;

describe("filters", () => {
  test("active channels by default, archived ones a choice away", () => {
    expect(ids(filterChannelOverview(rows, CHANNEL_OVERVIEW_FILTERS))).toEqual(["c-1", "c-2", "c-3", "c-4", "c-5"]);
    expect(ids(filterChannelOverview(rows, { ...CHANNEL_OVERVIEW_FILTERS, state: "archived" }))).toEqual(["c-6"]);
    expect(filterChannelOverview(rows, { ...CHANNEL_OVERVIEW_FILTERS, state: "all" })).toHaveLength(6);
    expect(channelOverviewCounts(rows)).toEqual({ active: 5, archived: 1, all: 6 });
  });

  test("by type (voice wins over the layout), visibility and words across name, topic, sector and apps", () => {
    expect(channelOverviewKind(rows[3] as ChannelOverviewRow)).toBe("voice");
    expect(ids(filterChannelOverview(rows, { ...CHANNEL_OVERVIEW_FILTERS, kind: "chat" }))).toEqual(["c-1", "c-5"]);
    expect(ids(filterChannelOverview(rows, { ...CHANNEL_OVERVIEW_FILTERS, visibility: "private" }))).toEqual([
      "c-3",
      "c-5",
    ]);
    expect(ids(filterChannelOverview(rows, { ...CHANNEL_OVERVIEW_FILTERS, query: "#DISEÑO" }))).toEqual(["c-2"]);
    expect(ids(filterChannelOverview(rows, { ...CHANNEL_OVERVIEW_FILTERS, query: "ventas" }))).toEqual(["c-2"]);
    expect(ids(filterChannelOverview(rows, { ...CHANNEL_OVERVIEW_FILTERS, query: "monitor" }))).toEqual(["c-3"]);
    expect(channelOverviewFiltered(CHANNEL_OVERVIEW_FILTERS)).toBe(false);
    expect(channelOverviewFiltered({ ...CHANNEL_OVERVIEW_FILTERS, query: " x " })).toBe(true);
  });
});

describe("facts", () => {
  const now = new Date("2026-12-14T10:00:00.000Z");
  test("who is in it, its apps and last activity where the reader reads it", () => {
    const line = channelOverviewFacts(t, "en", rows[2] as ChannelOverviewRow, now);
    expect(line).toContain("channelsAdmin.people");
    expect(line).toContain("Monitor");
    expect(line).toContain("channelsAdmin.lastActivity");
  });

  test("a private channel the reader isn't in says so and nothing of its inside", () => {
    const line = channelOverviewFacts(t, "en", rows[4] as ChannelOverviewRow, now);
    expect(line).toBe("channelsAdmin.notInside");
  });
});

describe("actions", () => {
  test("a channel the reader reads offers everything; #general is never archived nor made private", () => {
    expect(channelOverviewActions(rows[2] as ChannelOverviewRow)).toEqual([
      "open",
      "edit",
      "layout",
      "visibility",
      "members",
      "alertRules",
      "archive",
    ]);
    expect(channelOverviewActions(rows[0] as ChannelOverviewRow)).toEqual(["open", "edit", "layout", "members"]);
  });

  test("outside a private channel only its settings; archived only comes back; voice keeps its layout", () => {
    expect(channelOverviewActions(rows[4] as ChannelOverviewRow)).toEqual(["edit", "visibility", "archive"]);
    expect(channelOverviewActions(rows[5] as ChannelOverviewRow)).toEqual(["unarchive"]);
    expect(channelOverviewActions(rows[3] as ChannelOverviewRow)).not.toContain("layout");
  });
});
