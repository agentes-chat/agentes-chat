import {
  and,
  type Database,
  type Executor,
  eq,
  inArray,
  isNotNull,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { type MailRoot, messageRoot } from "../authority";
import { ACTIVE_RUN_STATUSES } from "../run-inbox";
import { lockWorkspaceMail } from "./limits";

const { agentConsultations, agentMailItems, agentRuns, messages } = schema;

/**
 * The runs a move to Spam ends (ADR 0333). The move marks those at work in its own transaction, under
 * `lockWorkspaceMail`. From then on the mark decides, not where the email is: it may be back before the run takes its
 * next turn, and answered by a run of its own. An email whose `run_id` is a marked run is one that lost its answer.
 */

/** Of an email that came in: no answer to it has left or is leaving. */
export const UNANSWERED = sql`not exists (select 1 from agent_mail_items o
  where o.answers_id = ${agentMailItems.id} and o.state <> 'failed')`;

/** What a call of such a run is told. */
export const CUT_REFUSAL = "This email was moved to Spam, so nothing more is done for it. End your turn.";

/** Whether a move to Spam ended this run. Under `lockWorkspaceMail`, or it may be a moment old. */
export async function isCut(db: Executor, runId: string): Promise<boolean> {
  const [run] = await db.select({ cut: agentRuns.mailSetAside }).from(agentRuns).where(eq(agentRuns.id, runId));
  return run?.cut === true;
}

/**
 * Ends the work on the emails of a room, once they are held: its own runs, and those of colleagues they asked. Returns
 * every run that ever worked there, whose requests go too.
 */
export async function cutWork(tx: Executor, orgId: string, roomId: string): Promise<string[]> {
  const work = rowsOf<{ id: string }>(
    await tx.execute(sql`with recursive work(id) as (
        select r.id from ${agentRuns} r where r.org_id = ${orgId}::uuid and r.channel_id = ${roomId}::uuid
        union select c.target_run_id from work join ${agentConsultations} c on c.asker_run_id = work.id
          where c.target_run_id is not null)
      select id from work`),
  ).map((r) => r.id);
  if (work.length > 0) await cut(tx, orgId, inArray(agentRuns.id, work));
  return work;
}

async function cut(tx: Executor, orgId: string, which: SQL) {
  const runs = await tx
    .update(agentRuns)
    .set({ mailSetAside: true })
    .where(and(eq(agentRuns.orgId, orgId), which, inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES])))
    .returning({ id: agentRuns.id, triggerMessageId: agentRuns.triggerMessageId });
  for (const { id, triggerMessageId } of runs) {
    const root = await messageRoot(tx, orgId, triggerMessageId);
    if (root.kind !== "app" || !root.mail) continue;
    const { itemId, messageId } = root.mail;
    // One that a follow-up or a colleague's answer woke is not the run its email started. Not for work left over from
    // before that email was last answered anew (`answerAgain`).
    await tx
      .update(agentMailItems)
      .set({ runId: id })
      .where(
        and(
          eq(agentMailItems.id, itemId),
          eq(agentMailItems.state, "held"),
          UNANSWERED,
          sql`not exists (select 1 from ${messages} l join ${messages} m on m.org_id = l.org_id
              and m.channel_id = l.channel_id
            where m.org_id = ${orgId}::uuid and m.id = ${messageId}::uuid and l.author_type = 'app'
              and l.meta->'mail'->>'itemId' = ${itemId} and l.id > m.id)`,
        ),
      );
  }
}

/**
 * Whether a run an email started goes no further: a move to Spam ended it, or what it goes back to is hidden. One woken
 * since the move is ended here, so its email is answered anew once it is back. So is one of what an ended run had left
 * to come back to: the email it is about has a run of its own.
 */
export async function mailSetAside(
  db: Database,
  run: { id: string; orgId: string },
  { messageId }: NonNullable<MailRoot["mail"]>,
): Promise<boolean> {
  if (await isCut(db, run.id)) return true;
  const hidden = async (tx: Executor) => {
    const [message] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.orgId, run.orgId), eq(messages.id, messageId), isNotNull(messages.deletedAt)));
    return message !== undefined;
  };
  if (!(await hidden(db))) return false;
  return db.transaction(async (tx) => {
    await lockWorkspaceMail(tx, run.orgId);
    if (!(await hidden(tx))) return false;
    await cut(tx, run.orgId, eq(agentRuns.id, run.id));
    return true;
  });
}
