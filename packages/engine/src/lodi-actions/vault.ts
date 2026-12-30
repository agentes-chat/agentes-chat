import type { PubSub } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import { heldOffers } from "../held-offers";
import { can, getMembership } from "../organizations";
import { personBehindCall, relayedRequest } from "../requester";
import type { ToolContext, ToolOutput } from "../tools/types";
import { setKeyAddress, VaultRefusal, vaultRefusalOutput } from "../vault";
import type { ActionDeps, WorkspaceAction } from "../workspace-actions";
import { AlreadySoError, obj, same, str, words } from "./shared";

const set = (deps: ActionDeps, actorId: string, orgId: string, itemId: string, host: string, on: boolean) =>
  setKeyAddress({ db: deps.db, pubsub: deps.pubsub }, actorId, orgId, itemId, host, on);

/** One more address for a key (ADR 0353). Only its refusal offers it: an agent never asks for one by itself. */
export const keyAddressAction: WorkspaceAction = {
  id: "add_key_address",
  does: "Let a Vault key also go to an address it was refused.",
  input: { type: "object", properties: {}, additionalProperties: false },
  mode: "card",
  standing: true,
  needs: "manage_credentials",
  here: () => false,
  makes: () => true,
  async resolve() {
    return "Its card is offered by itself when a command is refused the address. A person can also write it on the key's page in the Vault.";
  },
  async run(deps, actorId, orgId, input) {
    const [id, address] = [str(input.itemId), str(input.address)];
    const { changed, name } = await set(deps, actorId, orgId, id, address, true);
    if (!changed) throw new AlreadySoError(`${name} already goes to ${address}`);
    return {
      target: { type: "workspace", id, title: name },
      words: words({ name, address }),
      before: { address: null },
      after: { address },
    };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const address = str((a.after as { address?: unknown } | null)?.address);
    const { changed } = await set(deps, actorId, a.orgId, a.targetId, address, direction === "redo");
    if (!changed) throw changedSince();
    return undefined;
  },
};

/**
 * What a command refused a key's address answers (null for any other error). The person behind the run gets a card to
 * add the address in one press when they edit that key; else the refusal alone says who may.
 */
export async function offerKeyAddress(
  deps: { pubsub?: PubSub },
  ctx: ToolContext,
  error: unknown,
): Promise<ToolOutput | null> {
  const refusal = error instanceof VaultRefusal && error.address ? vaultRefusalOutput(error) : null;
  if (!refusal || !(error instanceof VaultRefusal) || !error.address) return null;
  const { item, known, host } = error.address;
  const person = (await relayedRequest(ctx)) ? null : await personBehindCall(ctx);
  if (!person) return refusal;
  const personal = item.ownerUserId !== null;
  const edits = personal
    ? item.ownerUserId === person
    : can(await getMembership(ctx.db, person, ctx.orgId), "manage_credentials");
  if (!edits) return refusal;
  const input = { itemId: item.id, address: host };
  // Tried again in the same turn: its card is there already.
  const { messages } = schema;
  const posted = await ctx.db
    .select({ meta: messages.meta })
    .from(messages)
    .where(
      and(eq(messages.orgId, ctx.orgId), eq(messages.agentRunId, ctx.runId), sql`${messages.meta} ? 'actionCard'`),
    );
  const offered = [...posted.map((m) => m.meta), ...(await heldOffers(ctx.db, ctx.runId))].some((meta) => {
    const { params } = obj(meta.actionCard);
    return obj(params).action === keyAddressAction.id && same(obj(params).input, input);
  });
  if (offered) return refusal;
  const [{ offerWorkspaceAction }, { cardsLeft, hopOf }] = await Promise.all([
    import("../workspace-actions"),
    import("../setup-tools"),
  ]);
  const offer = await offerWorkspaceAction(
    { ...deps, cardsLeft, hopOf },
    ctx,
    person,
    // Their own key: theirs to decide, whatever their roles.
    personal ? { ...keyAddressAction, needs: null, self: true } : keyAddressAction,
    { input, words: words({ name: item.keyName ?? item.id, known: known.join(", "), address: host }) },
    "",
  ).catch(() => null);
  return offer && !offer.isError ? { ...refusal, content: `${refusal.content}\n${offer.content}` } : refusal;
}
