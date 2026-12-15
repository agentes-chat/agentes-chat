import { AsyncLocalStorage } from "node:async_hooks";
import { type Executor, sql } from "@agenteschat/db";
import { absorb } from "./provenance";
import { forgetStoredAudiences, storedAudience } from "./reach";
import type { SharingSource } from "./sharing";

// Bound by the trusted gateway, never supplied by a model or a tool result.
// Calls and approvals can overlap, so a run-level mutable "last tool" is unsafe.
type Call = { orgId: string; runId: string; source: SharingSource; deferFile?: boolean; owner?: string };
export const sourceCall = new AsyncLocalStorage<Call>();
export async function absorbPrivate(db: Executor, orgId: string, runId: string, owner: string) {
  const call = sourceCall.getStore();
  if (!call || call.orgId !== orgId || call.runId !== runId) {
    await absorb(db, orgId, runId, { audience: [owner], reached: true });
    return;
  }
  if (call.deferFile) {
    const kept = await storedAudience(db, orgId, runId);
    if (!kept?.includes(owner)) throw new Error("Unavailable file");
    call.owner = owner;
    return;
  }
  forgetStoredAudiences(db);
  const p = { audience: [owner], reached: true, sharingSource: JSON.stringify(call.source) };
  await db.execute(
    sql`select run_absorb_into(id,${JSON.stringify(p)}::jsonb) from agent_runs where org_id=${orgId}::uuid and id=${runId}::uuid`,
  );
}
