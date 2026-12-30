import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, gt, inArray, isNull, ne, schema, sql } from "@agenteschat/db";
import {
  isCredential,
  publishSecret,
  REQUEST_SECRET_TOOL,
  type SecretRequestRow,
  savedKeyNames,
  secretRequestView,
  siteSecretGone,
  syncSecretMessage,
} from "./secrets";

/**
 * How the first use of what a person gave on a card went (ADR 0144): the card says it is being tested from the answer
 * on, then what came of it. A refused one is asked for again on the same card, once.
 */

const { agentRunSteps: steps, messages, secretRequests, vaultUses } = schema;

type RunRef = { orgId: string; runId: string };

/** One login or key a person gave the run on a card. */
export interface GivenSecret {
  row: SecretRequestRow;
  /** On a card for several, which one. */
  index: number | null;
  name: string;
  /** The Vault's item, when it answered: its uses are recorded. Null: it went to the computer. */
  itemId: string | null;
  /** It was already asked for again after a refusal: another refusal is the last word. */
  again: boolean;
  /** When the person gave it. */
  at: Date;
}

/** What people gave this run on its cards, the last card first. */
export async function secretsGiven(db: Executor, { orgId, runId }: RunRef): Promise<GivenSecret[]> {
  const rows = await db
    .select()
    .from(secretRequests)
    .where(
      and(eq(secretRequests.orgId, orgId), eq(secretRequests.runId, runId), eq(secretRequests.status, "delivered")),
    )
    .orderBy(sql`${secretRequests.createdAt} desc`);
  // A site's password its computer no longer keeps wasn't refused: it is gone, and asked for as the first time.
  const kept = rows.filter((row) => isCredential(row) && (row.vaultItemId !== null || !siteSecretGone(row)));
  return kept.flatMap((row): GivenSecret[] => {
    const at = row.deliveredAt ?? row.createdAt;
    if (!row.items) return [{ row, index: null, name: row.name, itemId: row.vaultItemId, again: row.replaces, at }];
    return row.items.flatMap((item, index) =>
      item.state === "saved"
        ? [
            {
              row,
              index,
              name: item.name,
              itemId: item.itemId,
              again: item.trial === "refused",
              // Its own, not its card's: the others of a card asked again are copied to the next one as they were.
              at: item.answeredAt ? new Date(item.answeredAt) : at,
            },
          ]
        : [],
    );
  });
}

/** Whether the run called a tool other than `request_secret` after `since` (so a key given then could have been refused). */
export async function triedSince(db: Executor, runId: string, since: Date) {
  const [call] = await db
    .select({ id: steps.id })
    .from(steps)
    .where(
      and(
        eq(steps.runId, runId),
        eq(steps.kind, "tool_call"),
        gt(steps.createdAt, since),
        ne(sql`${steps.data}->>'name'`, REQUEST_SECRET_TOOL),
      ),
    )
    .limit(1);
  return call !== undefined;
}

/** What of `given` the run hasn't used since it asked: a Vault item with no use recorded, else no tool called at all. */
export async function unusedSecrets(db: Executor, run: RunRef, given: GivenSecret[]): Promise<GivenSecret[]> {
  const ids = given.flatMap((g) => g.itemId ?? []);
  const uses =
    ids.length > 0
      ? await db
          .select({ itemId: vaultUses.itemId, at: vaultUses.createdAt })
          .from(vaultUses)
          .where(
            and(
              eq(vaultUses.orgId, run.orgId),
              eq(vaultUses.runId, run.runId),
              inArray(vaultUses.itemId, ids),
              inArray(vaultUses.action, ["fill", "key"]),
            ),
          )
      : [];
  const out: GivenSecret[] = [];
  for (const g of given) {
    const used = g.itemId
      ? // Given again under the same item: only a use of the new value counts.
        uses.some((u) => u.itemId === g.itemId && (!g.again || u.at >= g.at))
      : await triedSince(db, run.runId, g.at);
    if (!used) out.push(g);
  }
  return out;
}

/** The names of what the run was given and never tried: its reply couldn't say whether it works. */
export async function untriedSecrets(db: Executor, run: RunRef): Promise<string[]> {
  const given = (await secretsGiven(db, run)).filter((g) => g.row.trial === "testing");
  return (await unusedSecrets(db, run, given)).map((g) => g.name);
}

/** The agent says how these went (`request_secret` with `worked` or `refused`), for their card. Only what it used counts. */
export async function secretsTried(
  deps: { db: Database; pubsub?: PubSub },
  run: RunRef,
  names: string[],
  outcome: "worked" | "refused",
): Promise<{ content: string; isError?: boolean }> {
  const { db } = deps;
  const given = await secretsGiven(db, run);
  const told: GivenSecret[] = [];
  for (const name of names) {
    let found: GivenSecret | undefined;
    // The person may have picked a key under another name: the agent uses it by its own.
    for (const g of given) {
      if (g.name === name || (g.itemId && (await savedKeyNames(db, g.row)).get(g.itemId) === name)) {
        found = g;
        break;
      }
    }
    if (!found) return { content: `Nobody gave you ${name} on a card in this task.`, isError: true };
    told.push(found);
  }
  const [idle] = await unusedSecrets(db, run, told);
  if (idle) return { content: `You haven't used ${idle.name} since it was given: use it first.`, isError: true };
  for (const requestId of new Set(told.map((g) => g.row.id))) {
    const tried = new Set(told.flatMap((g) => (g.row.id === requestId ? (g.index ?? []) : [])));
    const said = (items: SecretRequestRow["items"]) =>
      items?.map((item, i) => (tried.has(i) && item.state === "saved" ? { ...item, trial: outcome } : item)) ?? null;
    const changed = await db.transaction(async (tx) => {
      // Its lock, as `reopenItems` takes it: another of its card asked again in the same turn, before or after this.
      const [row] = await tx.select().from(secretRequests).where(eq(secretRequests.id, requestId)).for("update");
      if (!row) return [];
      const items = said(row.items);
      const all =
        outcome === "refused" || !items || items.every((item) => item.state !== "saved" || item.trial === "worked");
      const own = await tx
        .update(secretRequests)
        // Asked again, its card is the next one's: this one keeps that it was refused.
        .set({ items, ...(all && !row.supersededBy ? { trial: outcome } : {}) })
        .where(eq(secretRequests.id, requestId))
        .returning();
      if (!items || !row.supersededBy) return own;
      const [next] = await tx
        .select()
        .from(secretRequests)
        .where(eq(secretRequests.id, row.supersededBy))
        .for("update");
      if (!next?.items) return own;
      return [
        ...own,
        ...(await tx
          .update(secretRequests)
          .set({ items: said(next.items) })
          .where(eq(secretRequests.id, next.id))
          .returning()),
      ];
    });
    for (const row of changed) await cardChanged(deps, row);
  }
  return {
    content:
      outcome === "worked"
        ? "Their card says it worked. Now answer what they asked."
        : "Their card says it didn't work. Say in one line what failed.",
  };
}

async function cardChanged(deps: { db: Database; pubsub?: PubSub }, row: SecretRequestRow) {
  await syncSecretMessage(deps.db, row);
  await publishSecret(deps, row, "secret.updated");
}

/** What `row` was answered with didn't work: `next`, the request asked in its place, takes its card (`takeCard`). */
export const secretRefused = (db: Executor, row: SecretRequestRow, next: string) =>
  db.update(secretRequests).set({ trial: "refused", supersededBy: next }).where(eq(secretRequests.id, row.id));

/**
 * Some of a card for several were refused: they are open again on `values`, the request asked in the card's place, the
 * others as they were answered. While that one is still open, another refused one joins it: one card, never two that
 * each show the other's as given. The request that waits on them.
 */
export async function reopenItems(
  deps: { db: Database; pubsub?: PubSub },
  before: SecretRequestRow,
  /** By its place on the card: why it is asked again. */
  refused: ReadonlyMap<number, string>,
  values: Pick<SecretRequestRow, "id" | "toolUseId" | "expiresAt">,
): Promise<string> {
  const reopened = (items: SecretRequestRow["items"]) =>
    (items ?? []).map((item, i) => {
      const purpose = refused.get(i);
      return purpose === undefined ? item : { ...item, purpose, state: null, itemId: null, trial: "refused" as const };
    });
  const { row, joined } = await deps.db.transaction(async (tx) => {
    // Its lock: two asked again in one turn come one after the other.
    const [now] = await tx.select().from(secretRequests).where(eq(secretRequests.id, before.id)).for("update");
    const [open] = now?.supersededBy
      ? await tx
          .select()
          .from(secretRequests)
          .where(
            and(
              eq(secretRequests.id, now.supersededBy),
              eq(secretRequests.status, "pending"),
              gt(secretRequests.expiresAt, sql`now()`),
            ),
          )
          .for("update")
      : [];
    const [row] = open
      ? await tx
          .update(secretRequests)
          .set({ items: reopened(open.items) })
          .where(eq(secretRequests.id, open.id))
          .returning()
      : await tx
          .insert(secretRequests)
          .values({
            ...values,
            orgId: before.orgId,
            runId: before.runId,
            agentId: before.agentId,
            channelId: before.channelId,
            requestedForUserId: before.requestedForUserId,
            name: before.name,
            label: before.label,
            purpose: before.purpose,
            targetKind: before.targetKind,
            publicKey: "",
            items: reopened(before.items),
            replaces: true,
            trial: "refused",
          })
          .returning();
    if (!row) throw new Error("the request was not saved");
    if (!open) await secretRefused(tx, before, row.id);
    return { row, joined: open !== undefined };
  });
  if (joined) await cardChanged(deps, row);
  return row.id;
}

/**
 * The card of the refused one `request` asks again for: it opens there again, in its place, instead of a second card.
 * Null: there is none (this is a first ask, or its message was deleted).
 */
export async function takeCard(tx: Executor, request: SecretRequestRow): Promise<SecretRequestRow | null> {
  const [before] = await tx
    .select({
      id: secretRequests.id,
      messageId: messages.id,
      channelId: secretRequests.channelId,
      threadId: secretRequests.threadId,
    })
    .from(secretRequests)
    .innerJoin(messages, and(eq(messages.orgId, secretRequests.orgId), eq(messages.id, secretRequests.messageId)))
    .where(
      and(
        eq(secretRequests.runId, request.runId),
        eq(secretRequests.supersededBy, request.id),
        eq(secretRequests.trial, "refused"),
        isNull(messages.deletedAt),
      ),
    );
  if (!before) return null;
  // The old request lets go of the message: a late change to it never writes over the one shown now.
  await tx.update(secretRequests).set({ messageId: null }).where(eq(secretRequests.id, before.id));
  const { messageId, channelId, threadId } = before;
  const [taken] = await tx
    .update(secretRequests)
    .set({ messageId, channelId, threadId })
    .where(eq(secretRequests.id, request.id))
    .returning();
  if (!taken) return null;
  await tx
    .update(messages)
    .set({
      meta: sql`${messages.meta} || ${JSON.stringify({ secretRequestId: taken.id, secretRequest: secretRequestView(taken) })}::jsonb`,
    })
    .where(and(eq(messages.orgId, taken.orgId), eq(messages.id, messageId)));
  return taken;
}
