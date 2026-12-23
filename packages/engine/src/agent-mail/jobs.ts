import { AgentMailError, MailAuthError } from "@agenteschat/adapters";
import { and, type Database, eq, isNull, schema } from "@agenteschat/db";
import type { NotificationDeps } from "../notifications";
import type { JobHandlers } from "../outbox";
import { claimSweep } from "../server-tasks";
import {
  AGENT_MAIL_PROVISION_JOB,
  AGENT_MAIL_RELEASE_JOB,
  AGENT_MAIL_RENAME_JOB,
  agentMailFor,
  agentMailServer,
  releaseLate,
} from "./addresses";
import { AGENT_MAIL_RECEIVED_JOB, receiveMail } from "./ingest";
import { fromNames } from "./names";
import { AGENT_MAIL_PAUSED_JOB, AGENT_MAIL_STATUS_JOB, type SentStatus, setSentStatus, tellMailPaused } from "./status";

const { agentAddresses, agents, organizations } = schema;

const KEY_REFUSED_EVERY_MS = 3600_000;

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
      address: agentAddresses.address,
      inboxId: agentAddresses.inboxId,
      enabled: agentAddresses.enabled,
      agent: agents.name,
      workspace: organizations.name,
    })
    .from(agentAddresses)
    .innerJoin(agents, eq(agents.id, agentAddresses.agentId))
    .innerJoin(organizations, eq(organizations.id, agentAddresses.orgId))
    .where(eq(agentAddresses.id, addressId));
  return row ?? null;
}

async function provision(db: Database, addressId: string, address: string) {
  const row = await addressWithNames(db, addressId);
  // Its agent or workspace went, maybe with an attempt before this one having made the inbox.
  if (!row) return releaseLate(db, address);
  const mail = agentMailFor(row.orgId);
  if (!mail || row.inboxId || !row.enabled) return;
  const unmade = and(eq(agentAddresses.id, addressId), isNull(agentAddresses.inboxId));
  let inboxId: string;
  try {
    ({ inboxId } = await mail.createInbox({ address: row.address, fromNames: fromNames(row.agent, row.workspace) }));
  } catch (error) {
    if (error instanceof AgentMailError && !error.retryable)
      await db.update(agentAddresses).set({ state: "failed", updatedAt: new Date() }).where(unmade);
    throw error;
  }
  await db.update(agentAddresses).set({ inboxId, state: "ready", updatedAt: new Date() }).where(unmade);
  const now = await addressWithNames(db, addressId);
  if (!now) return releaseLate(db, row.address);
  // Renamed while it was made, when there was no inbox to rename yet.
  if (now.agent !== row.agent || now.workspace !== row.workspace) await rename(db, addressId);
}

async function rename(db: Database, addressId: string) {
  const row = await addressWithNames(db, addressId);
  if (row?.inboxId) await agentMailFor(row.orgId)?.renameInbox(row.inboxId, fromNames(row.agent, row.workspace));
}

/** Not `agentMailFor`: an inbox goes whichever workspaces have the feature now. */
async function release(address: string) {
  const server = agentMailServer();
  if (!server) throw new AgentMailError("AGENT_MAIL_* is not set: this inbox can't be deleted", true, "off");
  await server.mail.deleteInbox(address);
}

/** The jobs of agents' own email, there with the feature off too: one queued before must not fail as unknown. */
export function agentMailJobHandlers({ db, pubsub }: Pick<NotificationDeps, "db" | "pubsub">): JobHandlers {
  const run = (work: () => Promise<void>) =>
    work().catch(async (error) => {
      throw await mailJobError(db, error);
    });
  return {
    [AGENT_MAIL_PROVISION_JOB]: (job) =>
      run(() => provision(db, String(job.payload.addressId), String(job.payload.address))),
    [AGENT_MAIL_RENAME_JOB]: (job) => run(() => rename(db, String(job.payload.addressId))),
    [AGENT_MAIL_RELEASE_JOB]: (job) => run(() => release(String(job.payload.address))),
    [AGENT_MAIL_RECEIVED_JOB]: ({ payload }) =>
      run(() => receiveMail(db, { inboxId: String(payload.inboxId), emailId: String(payload.emailId) })),
    [AGENT_MAIL_STATUS_JOB]: ({ payload }) => setSentStatus(db, payload as unknown as SentStatus),
    [AGENT_MAIL_PAUSED_JOB]: async ({ orgId, payload }) => {
      if (orgId) await tellMailPaused({ db, pubsub }, orgId, String(payload.since));
    },
  };
}
