import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Database } from "@agenteschat/db";
import { and, eq, gt, schema } from "@agenteschat/db";
import {
  deriveSecret,
  ForbiddenError,
  liveApp,
  NotFoundError,
  requireChannelAccess,
  type ShownApp,
} from "@agenteschat/engine";

/**
 * How a person gets into an agent's app (ADR 0344): a ticket from the door, on the address they are signed in at, and
 * then a cookie for that one app. Both are signed and end with the session they came from. The ticket, and what our own
 * page asks, also need a secret only this browser has. The app's own requests need the cookie alone, which no page can
 * read or plant (`__Host-`, `HttpOnly`).
 */
export interface AppPass {
  /** One is never taken for the other. */
  kind: "ticket" | "cookie";
  appId: string;
  /** The app's address, to know a cookie's app before anything is read. */
  name: string;
  userId: string;
  sessionId: string;
  /** SHA-256 of the browser's secret (`secretHash`). */
  hash: string;
  /** A ticket's own id: it works once. */
  id: string;
  /** Milliseconds. */
  until: number;
}

export const TICKET_MS = 60_000;
export const COOKIE_MS = 8 * 3600_000;

/** What our page sends the door in place of the browser's secret. */
export const secretHash = (secret: string) => createHash("sha256").update(secret).digest("base64url");
export const SECRET_HASH = /^[A-Za-z0-9_-]{43}$/;

const signature = (master: string, body: string) =>
  createHmac("sha256", deriveSecret(master, "shown-apps")).update(body).digest();

export function signPass(master: string, pass: AppPass): string {
  const body = Buffer.from(JSON.stringify(pass)).toString("base64url");
  return `${body}.${signature(master, body).toString("base64url")}`;
}

/** A pass of this kind this server signed and that hasn't run out, else null. */
export function readPass(master: string, token: string, kind: AppPass["kind"]): AppPass | null {
  const [body = "", given = "", ...rest] = token.split(".");
  const mac = Buffer.from(given, "base64url");
  const made = signature(master, body);
  if (rest.length > 0 || mac.length !== made.length || !timingSafeEqual(mac, made)) return null;
  // Read back, one signature has many spellings, and each would count as another visit.
  if (mac.toString("base64url") !== given) return null;
  const pass = JSON.parse(Buffer.from(body, "base64url").toString()) as AppPass;
  return pass.kind === kind && pass.until > Date.now() ? pass : null;
}

/** Whether a person may open an app now: whoever reads its conversation, as chat itself decides. */
export async function mayOpen(db: Database, userId: string, app: ShownApp): Promise<boolean> {
  try {
    await requireChannelAccess(db, userId, app.orgId, app.channelId);
    return true;
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError) return false;
    throw error;
  }
}

/** The live app a pass opens now, read fresh; `signed_out`: its session ended; `ended`: no app for this person. */
export async function openedBy(db: Database, pass: AppPass): Promise<ShownApp | "signed_out" | "ended"> {
  // What was opened with it goes on being looked at after its time.
  if (pass.until <= Date.now()) return "signed_out";
  const { sessions } = schema;
  const [session] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, pass.sessionId), eq(sessions.userId, pass.userId), gt(sessions.expiresAt, new Date())));
  if (!session) return "signed_out";
  const app = await liveApp(db, pass.appId);
  return app && (await mayOpen(db, pass.userId, app)) ? app : "ended";
}
