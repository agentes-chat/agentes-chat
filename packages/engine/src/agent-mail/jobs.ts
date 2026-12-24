import { AgentMailError, MailAuthError } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, isNull, schema } from "@agenteschat/db";
import { BusyJobError, type JobHandlers } from "../outbox";
import { claimSweep } from "../server-tasks";
import {
  AGENT_MAIL_PROVISION_JOB,
  AGENT_MAIL_RELEASE_JOB,
  AGENT_MAIL_RENAME_JOB,
  agentMailFor,
  agentMailServer,
  releaseLate,
  releasing,
  settleAddress,
} from "./addresses";
import {
  AGENT_MAIL_DOMAIN_JOB,
  AGENT_MAIL_DOMAIN_RELEASE_JOB,
  AGENT_MAIL_MOVE_JOB,
  checkDomain,
  moveAgents,
  removeAtProvider,
} from "./domains";
import { fromNames } from "./names";

const { agentAddresses, agentMailDomains, agents, organizations } = schema;

const KEY_REFUSED_EVERY_MS = 3600_000;
/** An inbox being deleted takes a call or two. */
const LEAVING_RETRY_MS = 30_000;

/**
 * `error`, to throw from a job. A key the provider refuses fails every job of every workspace alike: one an hour is
 * reported, the others only fail.
 */
export async function mailJobError(db: Database, error: unknown): Promise<unknown> {
  if (error instanceof MailAuthError && !(await claimSweep(db, "agentMail:key", KEY_REFUSED_EVERY_MS)))
    return Object.assign(error, { reported: true });
  return error;
}

async function addressWithNames(db: Database, addressId: string) {
  const [row] = await db
    .select({
      id: agentAddresses.id,
      orgId: agentAddresses.orgId,
      agentId: agentAddresses.agentId,
      domainId: agentAddresses.domainId,
      domainState: agentMailDomains.state,
      isCurrent: agentAddresses.isCurrent,
      address: agentAddresses.address,
      inboxId: agentAddresses.inboxId,
      enabled: agentAddresses.enabled,
      agent: agents.name,
      workspace: organizations.name,
    })
    .from(agentAddresses)
    .innerJoin(agents, eq(agents.id, agentAddresses.agentId))
    .innerJoin(organizations, eq(organizations.id, agentAddresses.orgId))
    .leftJoin(agentMailDomains, eq(agentMailDomains.id, agentAddresses.domainId))
    .where(eq(agentAddresses.id, addressId));
  return row ?? null;
}

async function provision(db: Database, addressId: string, address: string) {
  const row = await addressWithNames(db, addressId);
  // Its agent or workspace went, maybe with an attempt before this one having made the inbox.
  if (!row) return releaseLate(db, { id: addressId, address, inboxId: null });
  const mail = agentMailFor(row.orgId);
  if (!mail || row.inboxId || !row.enabled) return;
  // On a domain that isn't working: the sweep asks again once it is.
  if (row.domainId && row.domainState !== "ready") return;
  const leaving = async (tx: Executor) => {
    // Only an own domain's address had an owner before this one, whose inbox and email go first.
    if (row.domainId && (await releasing(tx, AGENT_MAIL_RELEASE_JOB, { address: row.address }))) {
      throw new BusyJobError("the inbox that had this address is still there", LEAVING_RETRY_MS);
    }
  };
  await leaving(db);
  const unmade = and(eq(agentAddresses.id, addressId), isNull(agentAddresses.inboxId));
  let inboxId: string;
  try {
    ({ inboxId } = await mail.createInbox({ address: row.address, fromNames: fromNames(row.agent, row.workspace) }));
  } catch (error) {
    if (!(error instanceof AgentMailError)) throw error;
    if (!error.retryable) {
      await db.update(agentAddresses).set({ state: "failed", updatedAt: new Date() }).where(unmade);
    } else if (error.retryAfterMs) {
      // Told when to come back: no attempt is spent, and until then the sweep doesn't take it for stuck.
      const until = new Date(Date.now() + error.retryAfterMs);
      await db.update(agentAddresses).set({ updatedAt: until }).where(unmade);
      throw new BusyJobError(error.message, error.retryAfterMs);
    }
    throw error;
  }
  await db.transaction(async (tx) => {
    await tx.update(agentAddresses).set({ inboxId, state: "ready", updatedAt: new Date() }).where(unmade);
    // Again with the row held, which that release looks at: one of us sees the other, or this could be its inbox.
    await leaving(tx);
  });
  const now = await addressWithNames(db, addressId);
  if (!now) return releaseLate(db, { id: addressId, address: row.address, inboxId });
  // Renamed while it was made, when there was no inbox to rename yet.
  if (now.agent !== row.agent || now.workspace !== row.workspace) await rename(db, addressId);
  if (!now.isCurrent) await db.transaction((tx) => settleAddress(tx, { id: now.agentId, orgId: now.orgId }));
}

async function rename(db: Database, addressId: string) {
  const row = await addressWithNames(db, addressId);
  if (row?.inboxId) await agentMailFor(row.orgId)?.renameInbox(row.inboxId, fromNames(row.agent, row.workspace));
}

/** Not `agentMailFor`: an inbox goes whichever workspaces have the feature now. */
async function release(db: Database, address: string, inboxId: string | null) {
  const server = agentMailServer();
  if (!server) throw new AgentMailError("AGENT_MAIL_* is not set: this inbox can't be deleted", true, "off");
  // An own domain's address may have a new owner by now, and the inbox may be that one's: held, so one being written
  // to its row this moment is seen.
  const [owner] = await db
    .select({ inboxId: agentAddresses.inboxId })
    .from(agentAddresses)
    .where(eq(agentAddresses.address, address))
    .for("share");
  if (owner?.inboxId && (!inboxId || owner.inboxId === inboxId)) return;
  await server.mail.deleteInbox(inboxId ?? address);
}

const idOrNull = (id: unknown) => (typeof id === "string" ? id : null);

/** The jobs of agents' own addresses, there with the feature off too: one queued before must not fail as unknown. */
export function agentMailJobHandlers(db: Database): JobHandlers {
  const run = (work: () => Promise<void>) =>
    work().catch(async (error) => {
      throw await mailJobError(db, error);
    });
  return {
    [AGENT_MAIL_PROVISION_JOB]: (job) =>
      run(() => provision(db, String(job.payload.addressId), String(job.payload.address))),
    [AGENT_MAIL_RENAME_JOB]: (job) => run(() => rename(db, String(job.payload.addressId))),
    [AGENT_MAIL_RELEASE_JOB]: (job) =>
      run(() => release(db, String(job.payload.address), idOrNull(job.payload.inboxId))),
    [AGENT_MAIL_DOMAIN_JOB]: (job) => run(() => checkDomain(db, String(job.payload.domainId))),
    [AGENT_MAIL_DOMAIN_RELEASE_JOB]: (job) =>
      run(() => removeAtProvider(db, String(job.payload.domain), idOrNull(job.payload.providerId))),
    [AGENT_MAIL_MOVE_JOB]: (job) => run(() => moveAgents(db, String(job.payload.orgId))),
  };
}
