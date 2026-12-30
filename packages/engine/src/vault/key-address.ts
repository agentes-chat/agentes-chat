/**
 * A key knows its address (ADR 0353), as a login knows its site: the hosts a person said it may go to, and the whole
 * list. A command that plainly sends it elsewhere (`key-hosts.ts`) is refused before it runs. A key with none goes
 * anywhere, as does one whose command doesn't tell where: nothing is asked.
 */
import { and, desc, type Executor, eq, schema } from "@agenteschat/db";
import { ValidationError } from "../errors";
import type { ItemRow } from "./access";
import { keyAddressOf } from "./key-hosts";
import { refuse } from "./refusals";
import { VAULT_LIMITS } from "./service";
import { hostOf } from "./views";

const { vaultUses } = schema;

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

/** A host for each site, the first of it: one more than a list holds is as many as a use tells. */
export function keySites(hosts: Iterable<string> = []): string[] {
  const sites: string[] = [];
  for (const host of hosts) {
    if (sites.length > VAULT_LIMITS.addresses) break;
    if (!isUnder(sites, host)) sites.push(host);
  }
  return sites;
}

/** Refuses a key on its way to a host that isn't on its list. */
export function checkKeyAddress(item: ItemRow, hosts: ReadonlySet<string> | undefined): void {
  if (item.kind !== "key" || item.addresses.length === 0) return;
  const other = [...(hosts ?? [])].find((host) => !isUnder(item.addresses, host));
  if (other) throw refuse.otherAddress(item, item.addresses, other);
}

/** The newest uses read for a suggestion. */
const SEEN_USES = 1000;

/**
 * Where a key with no address went so far, to suggest as its list: a host for each site, the newest first. Only from
 * runs that had read nothing from outside, the only ones whose host is kept (`recordVaultUse`). None past the most a
 * list holds: that key goes anywhere.
 */
export async function addressesSeen(db: Executor, item: ItemRow): Promise<string[]> {
  if (item.kind !== "key" || item.addresses.length > 0) return [];
  const uses = await db
    .select({ origin: vaultUses.origin })
    .from(vaultUses)
    .where(and(eq(vaultUses.orgId, item.orgId), eq(vaultUses.itemId, item.id), eq(vaultUses.action, "key")))
    .orderBy(desc(vaultUses.createdAt))
    .limit(SEEN_USES);
  const seen = keySites(uses.flatMap(({ origin }) => (origin ? [hostOf(origin)] : [])));
  return seen.length > VAULT_LIMITS.addresses ? [] : seen;
}
