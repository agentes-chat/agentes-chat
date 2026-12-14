import type { ChannelOverviewRow } from "@agenteschat/client";
import { ENG_ID, type FakeState, GENERAL_ID } from "./fake-api";

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

const row = (over: Partial<ChannelOverviewRow>): ChannelOverviewRow => ({
  id: ENG_ID,
  name: "eng",
  topic: "Código, erros e deploys",
  layout: "chat",
  voice: false,
  visibility: "public",
  audienceRoles: 0,
  sector: null,
  createdAt: at(9999),
  archivedAt: null,
  isMember: true,
  inside: true,
  people: 2,
  agents: 2,
  apps: [],
  lastActivityAt: at(5),
  ...over,
});

/**
 * Settings › Channels (ADR 0309) with one of each: a channel an app reads, #general, a private alerts channel I'm in,
 * a private one I'm not in (its name and settings alone), a voice channel in a sector and an archived one.
 */
export function withChannelOverview(state: FakeState): FakeState {
  state.channelOverview = [
    row({ apps: [{ id: "app-1", name: "Monitor", color: "teal", canPost: true }] }),
    row({ id: GENERAL_ID, name: "general", topic: "", people: 2, agents: 0 }),
    row({ id: "c-ops", name: "ops", layout: "alerts", visibility: "private", topic: "", agents: 0 }),
    row({
      id: "c-board",
      name: "board",
      visibility: "private",
      topic: "Diretoria",
      isMember: false,
      inside: false,
      people: null,
      agents: null,
      apps: null,
      lastActivityAt: null,
    }),
    row({
      id: "c-standup",
      name: "standup",
      voice: true,
      topic: "",
      sector: { id: "s-1", name: "Engenharia" },
      lastActivityAt: null,
    }),
    row({ id: "c-old", name: "old", archivedAt: at(60 * 24 * 3), topic: "" }),
  ];
  return state;
}
