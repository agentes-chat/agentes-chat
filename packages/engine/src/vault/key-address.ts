/**
 * A key knows its address (ADR 0353), as a login knows its site: the hosts it may go to, typed by a person or learned
 * from a use nothing from outside had a say in. A command that plainly sends it elsewhere (`key-hosts.ts`) is refused
 * before it runs. Never a question, and no block while the key has no address or the command doesn't tell where it goes.
 */
import { and, type Executor, eq, isNotNull, lt, ne, schema, sql } from "@agenteschat/db";
import { fedByRoutine, runAuthorityById, watchFed } from "../authority";
import { ValidationError } from "../errors";
import { outsideNames, runItselfReadOutside } from "../outside";
import { outsideFed } from "../tools/run-policy";
import type { ItemRow } from "./access";
import { keyAddressOf } from "./key-hosts";
import { refuse } from "./refusals";
import { VAULT_LIMITS, type VaultRun } from "./service";

const { vaultItems, vaultUses } = schema;

/** A key's hosts as a person typed them (`https://api.example.com/v1`, `api.example.com`), each once. */
export function cleanAddresses(raw: readonly string[] | undefined): string[] {
  const hosts = (raw ?? []).flatMap((text) => {
    const typed = text.trim().toLowerCase();
    if (!typed) return [];
    let host: string | null = null;
    try {
      host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(typed) ? typed.replace(/^[^:]+/, "http") : `http://${typed}`)
        .hostname;
    } catch {
      // Not an address: refused below.
    }
    if (!host || !keyAddressOf(host))
      throw new ValidationError("A key's address is one on the internet", "vault.address_invalid");
    return [host];
  });
  const max = VAULT_LIMITS.addresses;
  if (new Set(hosts).size > max)
    throw new ValidationError(`At most ${max} addresses`, "vault.too_long", { field: "address", max });
  return [...new Set(hosts)];
}

const isUnder = (known: readonly string[], host: string) => {
  const address = keyAddressOf(host);
  return known.some((k) => keyAddressOf(k) === address);
};

/**
 * Refuses a key on its way to `hosts` when they aren't its address; else what this use teaches (null: nothing).
 * An address a person typed is the whole list. One that was learned is only what was seen so far, so another address is
 * refused only when text from outside named it here and it isn't already the workspace's own (`isOurs`).
 */
export async function checkKeyAddress(
  db: Executor,
  run: VaultRun,
  item: ItemRow,
  hosts: ReadonlySet<string> | undefined,
): Promise<string[] | null> {
  const fresh = [...(hosts ?? [])].filter((host) => !isUnder(item.addresses, host));
  const [first] = fresh;
  if (!first || item.kind !== "key") return null;
  const known = item.addresses.length > 0;
  if (known && !item.addressesLearned) throw refuse.otherAddress(item, item.addresses, first);
  const clean = await readNothing(db, run);
  if (!clean && !known) return null;
  const addresses = fresh.flatMap((host) => keyAddressOf(host) ?? []);
  const named = await outsideNames(db, run, addresses);
  if (clean && !named) return fresh;
  if (!known || !named) return null;
  for (const host of fresh) if (!(await isOurs(db, run, host))) throw refuse.otherAddress(item, item.addresses, host);
  return null;
}

/** Whether nothing from outside started this run and it has read nothing from there. */
async function readNothing(db: Executor, run: VaultRun): Promise<boolean> {
  const authority = await runAuthorityById(db, run.orgId, run.runId);
  if (outsideFed(authority) || watchFed(authority) || fedByRoutine(authority)) return false;
  if (authority.kind === "person" && authority.relayed) return false;
  return !(await runItselfReadOutside(db, run.orgId, run.runId));
}

/** An address is the workspace's own when a login is saved for it, or one of its keys went there by yesterday. */
async function isOurs(db: Executor, run: VaultRun, host: string): Promise<boolean> {
  const address = keyAddressOf(host);
  const [logins, uses] = await Promise.all([
    db
      .select({ at: vaultItems.website })
      .from(vaultItems)
      .where(and(eq(vaultItems.orgId, run.orgId), eq(vaultItems.kind, "login"), isNotNull(vaultItems.website))),
    db
      .selectDistinct({ at: vaultUses.origin })
      .from(vaultUses)
      .where(
        and(
          eq(vaultUses.orgId, run.orgId),
          eq(vaultUses.action, "key"),
          isNotNull(vaultUses.origin),
          ne(vaultUses.runId, run.runId),
          lt(vaultUses.createdAt, sql`now() - interval '1 day'`),
        ),
      ),
  ]);
  return [...logins, ...uses].some(
    ({ at }) => at && URL.canParse(at) && keyAddressOf(new URL(at).hostname) === address,
  );
}

/** Keeps what a use taught, unless a person typed the key's address meanwhile. */
export async function learnAddresses(db: Executor, orgId: string, itemId: string, hosts: string[]): Promise<void> {
  const [item] = await db
    .select({ addresses: vaultItems.addresses, learned: vaultItems.addressesLearned })
    .from(vaultItems)
    .where(and(eq(vaultItems.orgId, orgId), eq(vaultItems.id, itemId)))
    .for("update");
  if (!item || (item.addresses.length > 0 && !item.learned)) return;
  const addresses = [...item.addresses, ...hosts.filter((host) => !isUnder(item.addresses, host))];
  if (addresses.length === item.addresses.length || addresses.length > VAULT_LIMITS.addresses) return;
  await db
    .update(vaultItems)
    .set({ addresses, addressesLearned: true })
    .where(and(eq(vaultItems.orgId, orgId), eq(vaultItems.id, itemId)));
}
