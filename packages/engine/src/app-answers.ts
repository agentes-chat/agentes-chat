import { and, type Executor, eq, gte, isNull, or, type SQL, schema, sql } from "@agenteschat/db";
import { appBehindRun, returnsTo } from "./authority";
import { postedAtOf } from "./message-place";
import type { NewMessage } from "./messages";
import { isAgentAnswerNotice } from "./notices";

const { messages } = schema;

/**
 * `meta.answersAppOf` on an agent's message: the person whose connected AI app asked for it and reads it there. For
 * that person alone it is no news: no `agent_reply` or `thread_reply`, and it never counts as unread (ADR 0071). Anyone
 * else in the conversation hears and counts it as any other. Only `insertMessageWithRuns` writes it. Mirrored in
 * packages/client (`lib/chat-look.ts`).
 */
export const answersAppOf = (meta: Record<string, unknown> | null | undefined): string | null => {
  const userId = meta?.answersAppOf;
  return typeof userId === "string" && userId ? userId : null;
};

/** SQL, on a message's `meta`: it answers the AI app of `userId`, so it is not unread for them. */
export const answersAppSql = (meta: SQL, userId: string): SQL =>
  sql`coalesce(${meta}->>'answersAppOf', '') = ${userId}`;

/** A question, an approval or a secret request: told by that flow, never as a message. */
export const waitsOnPerson = (meta: Record<string, unknown>) =>
  Boolean(meta.questionId || meta.approvalId || meta.secretRequestId);

/** What an agent's message carries when a person has something to do about it: an app can't do it for them. */
const ASKS = [
  "actionCard",
  "calendarProposalId",
  "replyChips",
  "codeSuggestion",
  "missionLink",
  "codingUpdate",
  // Why it can't answer yet, which its person may clear: no AI connected, a limit, a sign-in, a computer offline.
  "noAi",
  "usageWait",
  "brainUnavailable",
  "noInternet",
];
/** The cards of a screen handed to a person (`browser/handoff.ts`), told by their code alone. */
const HANDOFF_CODES = ["browser_handoff", "desktop_handoff"];

const asksPerson = (meta: Record<string, unknown>) =>
  waitsOnPerson(meta) || ASKS.some((k) => meta[k]) || HANDOFF_CODES.includes(meta.bodyCode as string);

/** The run whose words a message is, or that a line the server wrote for it (an answer, a task's end) goes back to. */
function runOf(input: NewMessage, meta: Record<string, unknown>): string | null {
  if (input.author.type !== "agent") return null;
  const own = input.author.runId ?? input.author.forRunId;
  if (own) return own;
  const notice = (meta.notice as { kind?: unknown } | undefined)?.kind;
  return isAgentAnswerNotice(meta) || notice === "talker_reply" || meta.machineTask ? returnsTo(meta) : null;
}

/**
 * The person whose connected AI app the message `input` answers, for its `answersAppOf`: its run's chain roots in a
 * message that app sent. Null for what is theirs to hear anyway: something they have to do, a DM the agent sends for
 * someone, a routine's result, and anything once they wrote themselves (typed, or from an outside chat) into the
 * conversation it goes to or the run since the app's message, since it answers them too.
 */
export async function askedByAppOf(db: Executor, input: NewMessage): Promise<string | null> {
  const meta = input.meta ?? {};
  const runId = runOf(input, meta);
  if (!runId || asksPerson(meta) || meta.agentDm || meta.viaRoutine || meta.routine) return null;
  const app = await appBehindRun(db, input.orgId, runId);
  if (!app) return null;
  const [wrote] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, input.orgId),
        eq(messages.channelId, input.channelId),
        eq(messages.authorUserId, app.personId),
        gte(messages.createdAt, new Date(postedAtOf(app.messageId))),
        sql`${messages.origin} in ('app', 'surface')`,
        // A routine's call is stored under its creator's name.
        sql`${messages.meta}->'routine' is null`,
        isNull(messages.deletedAt),
        or(
          input.threadId ? eq(messages.threadId, input.threadId) : isNull(messages.threadId),
          sql`${messages.meta}->'steeredRunIds' ? ${runId}`,
        ),
      ),
    )
    .limit(1);
  return wrote ? null : app.personId;
}
