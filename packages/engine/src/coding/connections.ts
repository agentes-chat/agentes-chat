import { and, type Database, eq, isNull, schema } from "@agenteschat/db";
import { codingApps, type PairedCodingAppId } from "@agenteschat/providers/coding";
import { recordAudit } from "../audit";
import { deviceComputerColumns } from "../device-resolve";
import { audienceAllows, machineRule, personalComputer } from "../devices";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import type { MachineCaller } from "../machine-hub";
import { requireChangePermission, requirePermission } from "../organizations";
import type { CodingDeps } from "./access";

const { machines, codingConnections: links, codingDestinations: destinations } = schema;
const columns = {
  ...deviceComputerColumns,
  access: machines.access,
  execAllowed: machines.execAllowed,
  executors: machines.executors,
  protocol: machines.protocol,
};

const active = (orgId: string) =>
  and(
    eq(machines.orgId, orgId),
    eq(machines.kind, "connected"),
    isNull(machines.deletedAt),
    isNull(machines.movedToMachineId),
  );

function usable(machine: Pick<typeof machines.$inferSelect, keyof typeof columns>) {
  return personalComputer(machine) && (machine.access?.tools.commands ?? machine.execAllowed);
}

/** A connection belongs to one app on one computer, even if several apps share the runner.
 * Ownership must still match the person who paired it, on every read and every turn. */
const onComputer = (provider: PairedCodingAppId) =>
  and(
    eq(links.provider, provider),
    eq(links.orgId, machines.orgId),
    eq(links.machineId, machines.id),
    eq(links.ownerUserId, machines.pairedByUserId),
  );

async function owned(db: Database, provider: PairedCodingAppId, orgId: string, userId: string, machineId?: string) {
  return db
    .select({ ...columns, linkId: links.id })
    .from(machines)
    .leftJoin(links, onComputer(provider))
    .where(and(active(orgId), eq(machines.pairedByUserId, userId), machineId ? eq(machines.id, machineId) : undefined))
    .orderBy(machines.name, machines.id);
}

interface PairingDriver<Input> {
  protocol: number;
  refusal(reason: "unsupported" | "unavailable"): Error;
  pair(hub: MachineCaller, machineId: string, id: string, input: Input): Promise<void>;
  forget(hub: MachineCaller, machineId: string, id: string): Promise<unknown>;
}

export type CodingPairing<
  Input extends { machineId: string },
  Id extends PairedCodingAppId = PairedCodingAppId,
> = ReturnType<typeof codingPairing<Id, Input>>;

/** Keep the credential exchange in the app's driver. Shared storage holds only the identity of the pairing. */
export function codingPairing<Id extends PairedCodingAppId, Input extends { machineId: string }>(
  provider: Id,
  driver: PairingDriver<Input>,
) {
  async function targets(db: Database, orgId: string, userId: string, linkId?: string) {
    const rows = await db
      .select({ ...columns, linkId: links.id })
      .from(links)
      .innerJoin(machines, onComputer(provider))
      .where(and(active(orgId), eq(links.orgId, orgId), linkId ? eq(links.id, linkId) : undefined))
      .orderBy(machines.name, links.id);
    if (!rows.length) return [];
    const { roleIds } = await requirePermission(db, userId, orgId, "read");
    return rows
      .filter((m) => {
        if (!usable(m) || m.protocol < driver.protocol) return false;
        const rule = machineRule(m);
        return audienceAllows(rule.audience, rule.ownerUserId, { userId, roleIds }, rule.belongsToWorkspace);
      })
      .map((m) => ({ provider, id: m.linkId, machineId: m.id, label: m.name }));
  }

  async function devices(db: Database, userId: string, orgId: string) {
    await requirePermission(db, userId, orgId, "pair_computers");
    const rows = await owned(db, provider, orgId, userId);
    return {
      computers: rows.filter(usable).map((m) => ({ id: m.id, label: m.name })),
      // Keep disconnect available after the person switches off commands or the computer goes offline.
      links: rows.flatMap((m) => (m.linkId ? [{ id: m.linkId, machineId: m.id, label: m.name }] : [])),
    };
  }

  const duplicate = () => new ConflictError(`Disconnect ${codingApps[provider].label} before pairing it again.`);

  async function pair({ db, hub }: CodingDeps, userId: string, orgId: string, input: Input) {
    const { machineId } = input;
    await requireChangePermission(db, userId, orgId, "pair_computers");
    const [machine] = await owned(db, provider, orgId, userId, machineId);
    if (!machine || !usable(machine)) throw new ForbiddenError();
    if (machine.linkId) throw duplicate();
    if (machine.protocol < driver.protocol) throw driver.refusal("unsupported");
    if (!hub) throw driver.refusal("unavailable");
    const id = Bun.randomUUIDv7();
    await driver.pair(hub, machineId, id, input);
    try {
      await db.transaction(async (tx) => {
        await requireChangePermission(tx, userId, orgId, "pair_computers");
        const [fresh] = await owned(tx, provider, orgId, userId, machineId);
        if (!fresh || !usable(fresh) || fresh.protocol < driver.protocol) throw new ForbiddenError();
        const [created] = await tx
          .insert(links)
          .values({ id, provider, orgId, machineId, ownerUserId: userId })
          .onConflictDoNothing()
          .returning({ id: links.id });
        if (!created) throw duplicate();
        await recordAudit(tx, {
          orgId,
          actor: { type: "person", id: userId },
          action: `coding.${provider}_paired`,
          target: { type: "machine", id: machineId },
        });
      });
    } catch (error) {
      // A losing concurrent pair can only clean up its own credential.
      await driver.forget(hub, machineId, id).catch(() => {});
      throw error;
    }
  }

  async function remove(
    { db, hub }: CodingDeps,
    orgId: string,
    id: string,
    caller: { userId: string } | { revokedOn: string },
  ) {
    const machineId = await db.transaction(async (tx) => {
      if ("userId" in caller) await requireChangePermission(tx, caller.userId, orgId, "pair_computers");
      const [removed] = await tx
        .delete(links)
        .where(
          and(
            eq(links.orgId, orgId),
            eq(links.provider, provider),
            eq(links.id, id),
            "userId" in caller ? eq(links.ownerUserId, caller.userId) : eq(links.machineId, caller.revokedOn),
          ),
        )
        .returning({ machineId: links.machineId });
      if (!removed) {
        if ("userId" in caller) throw new NotFoundError();
        return null;
      }
      await tx
        .delete(destinations)
        .where(and(eq(destinations.orgId, orgId), eq(destinations.provider, provider), eq(destinations.targetId, id)));
      await recordAudit(tx, {
        orgId,
        actor: "userId" in caller ? { type: "person", id: caller.userId } : { type: "system", id: null },
        action: `coding.${provider}_disconnected`,
        target: { type: "machine", id: removed.machineId },
      });
      return removed.machineId;
    });
    // Commit revocation before contacting a runner that may be offline.
    if (machineId && hub) await driver.forget(hub, machineId, id).catch(() => {});
  }

  return {
    provider,
    targets,
    devices,
    pair,
    forget: (deps: CodingDeps, userId: string, orgId: string, id: string) => remove(deps, orgId, id, { userId }),
    revoke: (deps: CodingDeps, orgId: string, id: string, machineId: string) =>
      remove(deps, orgId, id, { revokedOn: machineId }),
  };
}
