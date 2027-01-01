/** "Decidir aprovações" (`offer_approvals`, ADR 0137 §4): approvals waiting for this person, decided on the card. */
export interface ApprovalsCard {
  kind: "approvals";
  forUserId: string | null;
  approvalIds: string[];
  why: string;
  /** The right hand posted it by itself: the summary of what waits on this person. */
  digest?: boolean;
}

/** A message's card of approvals. Alone in its file: the app reads it as it starts, before any other card's words. */
export function approvalsCardOf(meta: Record<string, unknown> | null | undefined): ApprovalsCard | null {
  const raw = meta?.actionCard as { kind?: unknown; forUserId?: unknown; params?: unknown } | null | undefined;
  if (raw?.kind !== "approvals" || !raw.params || typeof raw.params !== "object") return null;
  const { approvalIds: named, why, digest } = raw.params as Record<string, unknown>;
  const approvalIds = Array.isArray(named) ? named.filter((id): id is string => typeof id === "string") : [];
  if (approvalIds.length === 0) return null;
  return {
    kind: "approvals",
    forUserId: typeof raw.forUserId === "string" ? raw.forUserId : null,
    approvalIds,
    why: typeof why === "string" ? why : "",
    ...(digest === true ? { digest: true } : {}),
  };
}
