// Apart from `session.ts`: sending a message needs only this, and the web app loads whatever sending needs as it opens.
import type { SessionApp } from "./coding";
import type { OwnCodingSession } from "./session";

/** The sessions the @ menu showed, by handle: a message names one by it, and the server needs to know which it was. */
const offered = new Map<string, OwnCodingSession>();
export function offerCodingSessions(orgId: string, sessions: readonly OwnCodingSession[]) {
  for (const s of sessions) offered.set(`${orgId}:${s.handle}`, s);
}

export interface CodingPick {
  handle: string;
  connectionId: string;
  sessionId: string;
  title: string;
  app: SessionApp;
}

/** The sessions a text being sent mentions. They wait on the message's own copy (`meta.codingPicks`), so one sent
 * later, from the outbox, still says which they were. */
export function codingPicks(orgId: string, body: string): CodingPick[] {
  const handles = new Set(
    Array.from(body.matchAll(/(?:^|[^\w@./])@([a-z0-9-]{2,32})(?![\w@-])/gi), (m) => m[1]?.toLowerCase()),
  );
  return [...handles]
    .flatMap((handle) => offered.get(`${orgId}:${handle}`) ?? [])
    .slice(0, 5)
    .map(({ handle, connectionId, id, title, app }) => ({ handle, connectionId, sessionId: id, title, app }));
}

export function codingPicksOf(meta: Record<string, unknown> | null | undefined): CodingPick[] {
  return Array.isArray(meta?.codingPicks) ? (meta.codingPicks as CodingPick[]) : [];
}
