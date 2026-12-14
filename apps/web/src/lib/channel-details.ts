import { askChannel, onChannelAsk, takeChannelAsk } from "@/components/sidebar-state";

/**
 * "Editar canal" and "Adicionar pessoas ou agentes" from outside the channel's page (the sidebar's right click and its
 * rows' hover buttons, Settings › Channels): the page opens its details, or goes straight to adding members, when it
 * shows that channel, now or once it mounts after the navigation. An alerts channel's board opens its "Alert rules" the
 * same way (ADR 0309). The ask itself is kept in `sidebar-state.ts`, which a screen reaches without this page's code.
 */
export type ChannelDetailsAsk = "details" | "add";

export function requestChannelDetails(channelId: string, ask: ChannelDetailsAsk = "details") {
  askChannel(channelId, ask);
}

/** What was asked for this channel, once (the page then opens its details); null otherwise. */
export function takeChannelDetails(channelId: string): ChannelDetailsAsk | null {
  const ask = takeChannelAsk(channelId, ["details", "add"]);
  return ask === "details" || ask === "add" ? ask : null;
}

export const onChannelDetails = onChannelAsk;

/** Whether an alerts channel's rules were asked for this channel, once. */
export const takeAlertRules = (channelId: string) => takeChannelAsk(channelId, ["rules"]) === "rules";

export const onAlertRules = onChannelAsk;
