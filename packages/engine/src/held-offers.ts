import { and, type Executor, eq, schema, sql } from "@agenteschat/db";

const { outbox } = schema;

/** The job a held card (`offer-cards.ts`) waits in: due when its time comes with no reply to stand under. */
export const OFFER_CARD_JOB = "offer_card.post";

/** After an ending with no reply: time for the line that says how it ended, which takes the cards with it. */
const ENDED_MS = 2000;

export const heldKey = (runId: string) => `${OFFER_CARD_JOB}:${runId}:`;

/** A run's held cards, by name: a range of the open jobs' index (`outbox_open_dedupe2_idx`). */
export const heldOf = (runId: string) =>
  and(
    eq(outbox.kind, OFFER_CARD_JOB),
    sql`starts_with(${outbox.dedupeKey}, ${heldKey(runId)})`,
    sql`${outbox.status} in ('pending', 'processing')`,
  );

/** The metas of the cards a run offered that nobody sees yet: they count among its cards. */
export async function heldOffers(db: Executor, runId: string): Promise<Record<string, unknown>[]> {
  const rows = await db.select({ payload: outbox.payload }).from(outbox).where(heldOf(runId));
  return rows.map((r) => r.payload.meta as Record<string, unknown>);
}

/** The run stopped working with no reply for its held cards to go under: their time is now. */
export const wakeOffers = (db: Executor, runId: string) =>
  db
    .update(outbox)
    .set({ nextAttemptAt: new Date(Date.now() + ENDED_MS) })
    .where(and(heldOf(runId), eq(outbox.status, "pending")));
