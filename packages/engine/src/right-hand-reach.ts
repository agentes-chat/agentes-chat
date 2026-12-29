import type { Executor } from "@agenteschat/db";
import { runAuthorityById, watchFed } from "./authority";
import { callAskBehind } from "./calls/asked";
import { guestHere } from "./calls/seats";
import { personBehindCall } from "./requester";
import { isRightHandId, rightHandReader } from "./right-hand";
import type { ToolContext } from "./tools/types";
import { outsideText } from "./tools/run-policy";

/**
 * Who the right hand works for in this run, and whether they alone get its answer: only they read it
 * (`rightHandReader`), and it isn't said aloud where a guest of the call or an outside meeting hears it. Null for any
 * other agent, and for a run nobody is behind or that text from outside started. What only that person may see needs
 * `alone`.
 */
export async function lodiReach(
  ctx: Pick<ToolContext, "orgId" | "agentId" | "channelId" | "runId" | "triggerMessageId"> & { db: Executor },
): Promise<{ personId: string; alone: boolean } | null> {
  if (!(await isRightHandId(ctx.db, ctx.orgId, ctx.agentId))) return null;
  const authority = await runAuthorityById(ctx.db, ctx.orgId, ctx.runId);
  if (outsideText(authority) || watchFed(authority)) return null;
  const reader = await rightHandReader(ctx);
  if (!reader) {
    const personId = await personBehindCall(ctx);
    return personId ? { personId, alone: false } : null;
  }
  const ask = await callAskBehind(ctx.db, ctx);
  const heard =
    (authority.kind === "person" && authority.apart === true) ||
    (ask !== null && (await guestHere(ctx.db, ask.callId, new Date())));
  return { personId: reader, alone: !heard };
}
