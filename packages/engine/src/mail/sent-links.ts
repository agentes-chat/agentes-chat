import { urlsIn } from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import { teammatesAt } from "../agent-mail/ingest";
import type { ToolOutput } from "../tools/types";
import { mailboxAddresses } from "./accounts";
import { asciiAddress, mailboxOf, normalizeAddress } from "./text";

const { mailAccounts } = schema;

/**
 * What a mailbox tool adds to its result's data for the outbound check (`checkOutboundUrl`): the links people outside
 * wrote in the emails it shows, whose senders know all they carry, and `sentTo`, the addresses the mailbox reads. Never
 * those from an address of the workspace (a member's, an agent's, a mailbox's connected now or before), where an agent
 * may have written them, or from no address. `text`: the email as the agent is shown it, which is all it can open and
 * keeps the list short.
 */
export async function sentLinks(
  db: Database,
  orgId: string,
  sentTo: string[],
  emails: { from: string | null | undefined; text: string }[],
): Promise<ToolOutput["data"]> {
  // One with nothing after a `?` is never refused for what it repeats.
  const linked = emails.flatMap(({ from, text }) => {
    const links = from ? urlsIn(text).filter((u) => u.includes("?")) : [];
    return from && links.length > 0
      ? [{ from: [normalizeAddress(from), asciiAddress(from), mailboxOf(from)], links }]
      : [];
  });
  if (linked.length === 0) return undefined;
  const [{ members, inside, lapsed }, mailboxes] = await Promise.all([
    teammatesAt(db, orgId, [...new Set(linked.flatMap((email) => email.from))]),
    db
      .select({ address: mailAccounts.address, aliases: mailAccounts.aliases })
      .from(mailAccounts)
      .where(eq(mailAccounts.orgId, orgId)),
  ]);
  // Gmail sends as the account's own spelling, whichever one the person connected it with.
  const mailbox = (address: string) => mailboxOf(asciiAddress(address));
  const connected = new Set(mailboxes.flatMap(mailboxAddresses).map(mailbox));
  const ours = (from: string) =>
    members.has(from) || inside.has(from) || lapsed.has(from) || connected.has(mailbox(from));
  const links = linked.flatMap((email) => (email.from.some(ours) ? [] : email.links));
  return links.length > 0 ? { sentLinks: [...new Set(links)], sentTo } : undefined;
}
