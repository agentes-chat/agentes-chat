import { MAESTRI_PROTOCOL, type MaestriAction, type MaestriReply } from "@agenteschat/adapters";
import { and, type Database, eq, isNull, schema } from "@agenteschat/db";
import { recordAudit } from "../audit";
import { deviceComputerColumns } from "../device-resolve";
import { audienceAllows, machineRule, personalComputer } from "../devices";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import type { MachineCaller } from "../machine-hub";
import { requireChangePermission, requirePermission } from "../organizations";
import type { CodingDeps } from "./access";

const { machines, maestriLinks: links, codingDestinations: destinations } = schema;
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

/** Only a computer's owner can pair it. The person's existing device sharing rule governs its use.
 * A new owner never acquires the previous owner's Wire access. */
export async function maestriTargets(db: Database, orgId: string, userId: string, linkId?: string) {
  const rows = await db
    .select({ ...columns, linkId: links.id })
    .from(links)
    .innerJoin(
      machines,
      and(
        eq(links.machineId, machines.id),
        eq(links.orgId, machines.orgId),
        eq(links.ownerUserId, machines.pairedByUserId),
      ),
    )
    .where(and(active(orgId), eq(links.orgId, orgId), linkId ? eq(links.id, linkId) : undefined))
    .orderBy(machines.name, links.id);
  if (!rows.length) return [];
  const { roleIds } = await requirePermission(db, userId, orgId, "read");
  return rows
    .filter((m) => {
      if (!usable(m) || m.protocol < MAESTRI_PROTOCOL) return false;
      const rule = machineRule(m);
      return audienceAllows(rule.audience, rule.ownerUserId, { userId, roleIds }, rule.belongsToWorkspace);
    })
    .map((m) => ({ id: m.linkId, machineId: m.id, label: m.name }));
}

async function owned(db: Database, orgId: string, userId: string, machineId?: string) {
  return db
    .select({ ...columns, linkId: links.id })
    .from(machines)
    .leftJoin(
      links,
      and(eq(machines.id, links.machineId), eq(machines.orgId, links.orgId), eq(links.ownerUserId, userId)),
    )
    .where(and(active(orgId), eq(machines.pairedByUserId, userId), machineId ? eq(machines.id, machineId) : undefined))
    .orderBy(machines.name, machines.id);
}

export async function maestriDevices(db: Database, userId: string, orgId: string) {
  await requirePermission(db, userId, orgId, "pair_computers");
  const rows = await owned(db, orgId, userId);
  return {
    computers: rows.filter(usable).map((m) => ({ id: m.id, label: m.name })),
    // Keep disconnect available even if the person switches off commands or takes a machine offline.
    links: rows.flatMap((m) => (m.linkId ? [{ id: m.linkId, machineId: m.id, label: m.name }] : [])),
  };
}

const errors = {
  unavailable: "Check that the computer is online and Maestri Wire is on.",
  invalid_code: "Get a new pairing code from Maestri Wire.",
  read_only: "Maestri needs Full control without screen access.",
  untrusted: "Verify the Tailscale address and Maestri security key.",
  unsupported: "Update Maestri and the connected computer.",
  failed: "Maestri did not confirm pairing.",
} as const;
function refusal(reason: keyof typeof errors) {
  return new ValidationError(errors[reason], `maestri.${reason}`);
}

type Pair = Omit<Extract<MaestriAction, { kind: "pair" }>, "kind"> & { machineId: string };

async function forget(hub: MachineCaller | null | undefined, machineId: string, pairingId: string) {
  await hub?.call<"maestri">(machineId, { op: "maestri", pairingId, action: { kind: "forget" } }).catch(() => {});
}

/** The short-lived code goes straight to the runner. No token, host or certificate is kept here. */
export async function pairMaestri(deps: CodingDeps, userId: string, orgId: string, input: Pair) {
  const { db, hub } = deps;
  const { machineId, host, port, code, securityKey } = input;
  await requireChangePermission(db, userId, orgId, "pair_computers");
  const [machine] = await owned(db, orgId, userId, machineId);
  if (!machine || !usable(machine)) throw new ForbiddenError();
  if (machine.linkId) throw new ConflictError("Disconnect Maestri before pairing it again.");
  if (machine.protocol < MAESTRI_PROTOCOL) throw refusal("unsupported");
  if (!hub) throw refusal("unavailable");
  // Explicit remote targets must be a single Tailscale address with the Wire security key.
  if (host && host !== "127.0.0.1") {
    const octets = host.split(".").map(Number);
    if (
      octets.length !== 4 ||
      octets.join(".") !== host ||
      octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255) ||
      octets[0] !== 100 ||
      !(Number(octets[1]) >= 64 && Number(octets[1]) <= 127) ||
      host === "100.100.100.200" ||
      !securityKey ||
      !/^(?:[a-f0-9]{64}|(?:[a-f0-9]{2}:){31}[a-f0-9]{2})$/i.test(securityKey)
    )
      throw refusal("untrusted");
  }
  const pairingId = Bun.randomUUIDv7();
  const reply: MaestriReply | null = await hub
    .call<"maestri">(machineId, {
      op: "maestri",
      pairingId,
      action: { kind: "pair", host, port, code, securityKey },
    })
    .catch(() => null);
  if (typeof reply?.ok !== "boolean") throw refusal("unavailable");
  if (!reply.ok) {
    throw refusal(reply.reason === "revoked" || !Object.hasOwn(errors, reply.reason) ? "failed" : reply.reason);
  }
  try {
    await db.transaction(async (tx) => {
      await requireChangePermission(tx, userId, orgId, "pair_computers");
      const [fresh] = await owned(tx, orgId, userId, machineId);
      if (!fresh || !usable(fresh)) throw new ForbiddenError();
      const [created] = await tx
        .insert(links)
        .values({ id: pairingId, orgId, machineId, ownerUserId: userId })
        .onConflictDoNothing()
        .returning({ id: links.id });
      if (!created) throw new ConflictError("Disconnect Maestri before pairing it again.");
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: userId },
        action: "coding.maestri_paired",
        target: { type: "machine", id: machineId },
      });
    });
  } catch (error) {
    await forget(hub, machineId, pairingId);
    throw error;
  }
}

export async function forgetMaestri(deps: CodingDeps, userId: string, orgId: string, linkId: string) {
  return removeMaestriLink(deps, orgId, linkId, { userId });
}

/** A confirmed Wire revocation must stop polls, while a temporary network failure keeps the pairing. */
export async function removeMaestriLink(
  deps: CodingDeps,
  orgId: string,
  linkId: string,
  caller: { userId: string } | { revokedOn: string },
) {
  const { db, hub } = deps;
  const machineId = await db.transaction(async (tx) => {
    if ("userId" in caller) await requireChangePermission(tx, caller.userId, orgId, "pair_computers");
    const [removed] = await tx
      .delete(links)
      .where(
        and(
          eq(links.orgId, orgId),
          "userId" in caller ? eq(links.ownerUserId, caller.userId) : eq(links.machineId, caller.revokedOn),
          eq(links.id, linkId),
        ),
      )
      .returning({ machineId: links.machineId });
    if (!removed) {
      if ("userId" in caller) throw new NotFoundError();
      return null;
    }
    await tx
      .delete(destinations)
      .where(
        and(eq(destinations.orgId, orgId), eq(destinations.provider, "maestri"), eq(destinations.targetId, linkId)),
      );
    await recordAudit(tx, {
      orgId,
      actor: "userId" in caller ? { type: "person", id: caller.userId } : { type: "system", id: null },
      action: "coding.maestri_disconnected",
      target: { type: "machine", id: removed.machineId },
    });
    return removed.machineId;
  });
  // Forget on the server first. A runner that is offline cannot keep a connection usable by the agent.
  if (machineId) await forget(hub, machineId, linkId);
}
