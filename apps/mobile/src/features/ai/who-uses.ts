import type { MachineAccountKind } from "@agenteschat/client";
import { ACCOUNT_KINDS } from "@agenteschat/client/lib/ai-accounts";
import type { AiSource } from "@agenteschat/client/lib/who-uses";
import { withQuery } from "./logic";

/*
 * "Quem usa?" (`WhoUses.tsx`) in an address: which AI the list is about and the agents that start checked. Pure.
 */

/** What the address of "Quem usa?" says (`/who-uses`). */
export interface WhoUsesParams {
  account?: string;
  key?: string;
  /** With `kind`: the sign-in a computer already had. */
  machineId?: string;
  kind?: string;
  /** The agents it was opened for, by comma. */
  ids?: string;
}

/** The address of "Quem usa?" for an account, an API key or a computer's own sign-in. */
export const whoUsesHref = (source: AiSource, agentIds: readonly string[] = []) =>
  withQuery("/who-uses", { ...("own" in source ? source.own : source), ids: agentIds.join(",") });

/** The AI an address names; null when it names none. */
export function whoSourceOf(p: WhoUsesParams): AiSource | null {
  if (p.account) return { account: p.account };
  if (p.key) return { key: p.key };
  const kind = ACCOUNT_KINDS.find((k): k is MachineAccountKind => k === p.kind);
  return p.machineId && kind ? { own: { machineId: p.machineId, kind } } : null;
}
