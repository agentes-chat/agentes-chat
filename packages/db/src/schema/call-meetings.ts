import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { calls } from "./calls";
import { artifacts } from "./storage";
import { organizations } from "./tenancy";

export type MeetingWay = "browser" | "guest";
export type MeetingPlatform = "meet" | "teams" | "zoom";
export type MeetingState = "starting" | "waiting" | "in" | "ended";
export type MeetingReason =
  | "not_admitted"
  | "refused_by_host"
  | "refused_by_platform"
  | "sign_in_needed"
  | "check_needed"
  | "bots_blocked"
  | "removed"
  | "meeting_ended"
  | "asked_to_leave"
  | "alone"
  | "time_limit"
  | "lost"
  | "page_changed"
  | "left";

/**
 * One agent brought to a meeting held elsewhere (Google Meet, Teams, Zoom), as a call of its own: the meeting's sound is
 * the member `u:meet_<id>` of that call. `browser`: a person presents the agent from their own browser; `guest`: the
 * voice service seats it as a guest. `link_enc` (the meeting's address, which may carry its passcode) and `token_hash`
 * (the sha256 of the guest view's secret) are cleared at the end.
 */
export const callMeetings = pgTable(
  "call_meetings",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callId: uuid().notNull(),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    byUserId: text().references(() => users.id, { onDelete: "set null" }),
    way: text().$type<MeetingWay>().notNull(),
    /** Null: a meeting brought with no address, picked by its presenter in their browser. */
    platform: text().$type<MeetingPlatform>(),
    linkEnc: jsonb().$type<{ ciphertext: string; wrappedDataKey: string; kekId: string }>(),
    /** What the agent is told of the meeting, and the files it reads for it: all it knows there. */
    brief: text().notNull().default(""),
    fileIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    state: text().$type<MeetingState>().notNull().default("starting"),
    /** Why it ended; null until then. */
    reason: text().$type<MeetingReason>(),
    tokenHash: text(),
    /** The file someone who may share it let the meeting see; null: none. */
    shownFileId: uuid().references(() => artifacts.id, { onDelete: "set null" }),
    keepTranscript: boolean().notNull().default(true),
    /** Its card in the call's conversation. */
    messageId: uuid(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** When it got in and could hear the meeting. */
    joinedAt: timestamp({ withTimezone: true }),
    /** When `state` last changed. */
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex("call_meetings_one_live").on(t.callId).where(sql`${t.state} <> 'ended'`),
    uniqueIndex("call_meetings_one_guest").on(t.orgId).where(sql`${t.state} <> 'ended' and ${t.way} = 'guest'`),
    index().on(t.orgId, t.callId),
    foreignKey({ columns: [t.orgId, t.callId], foreignColumns: [calls.orgId, calls.id] }).onDelete("cascade"),
    check("call_meetings_way", sql`${t.way} in ('browser', 'guest')`),
    check("call_meetings_platform", sql`${t.platform} in ('meet', 'teams', 'zoom')`),
    check("call_meetings_state", sql`${t.state} in ('starting', 'waiting', 'in', 'ended')`),
    check(
      "call_meetings_reason",
      sql`${t.reason} in ('not_admitted', 'refused_by_host', 'refused_by_platform', 'sign_in_needed', 'check_needed', 'bots_blocked', 'removed', 'meeting_ended', 'asked_to_leave', 'alone', 'time_limit', 'lost', 'page_changed', 'left')`,
    ),
  ],
);
