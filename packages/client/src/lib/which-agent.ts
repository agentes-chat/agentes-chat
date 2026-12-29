import type { Agent } from "../api/types";
import { isRightHand } from "./right-hand";

/**
 * The agents a mailbox or a database just connected may go to, the likeliest first: the one it was connected for,
 * those that already have another of its kind, the person's own, the rest, and the team's right hand last.
 */
export function likeliestFirst<A extends Pick<Agent, "id" | "builtin" | "ownerUserId">>(
  agents: readonly A[],
  { forAgent, has, me }: { forAgent?: string; has: ReadonlySet<string>; me: string },
): A[] {
  const rank = (a: A) => {
    if (a.id === forAgent) return 0;
    if (has.has(a.id)) return 1;
    if (isRightHand(a)) return 4;
    return a.ownerUserId === me ? 2 : 3;
  };
  return [...agents].sort((a, b) => rank(a) - rank(b));
}
