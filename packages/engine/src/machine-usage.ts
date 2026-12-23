/**
 * How busy a computer is now (ADR 0329): the share of its processors and memory in use, by everything on it, asked of
 * its runner as someone looks and never stored.
 */
import { COMPUTER_USAGE_PROTOCOL, type ComputerUsage } from "@agenteschat/adapters";
import type { Database } from "@agenteschat/db";
import type { MachineCaller } from "./machine-hub";
import { requireMachineManager } from "./machines";

/** A busy computer that takes longer than this to say so is asked again on the next look. */
const USAGE_TIMEOUT_MS = 5_000;

/**
 * Whether a computer can say how busy it is: never the workspace's own, which asking would keep awake (ADR 0161), nor
 * one whose runner is from before it could.
 */
export const saysUsage = (machine: { kind: string | null; protocol: number }) =>
  machine.kind !== "managed" && machine.protocol >= COMPUTER_USAGE_PROTOCOL;

const share = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);

/** For an admin or whoever connected it; null when it is offline, can't say, or didn't answer in time. */
export async function computerUsage(
  deps: { db: Database; hub: Pick<MachineCaller, "call" | "status"> },
  actorId: string,
  orgId: string,
  machineId: string,
): Promise<ComputerUsage | null> {
  const machine = await requireMachineManager(deps.db, actorId, orgId, machineId);
  if (!saysUsage(machine) || !(await deps.hub.status(machine.id))?.online) return null;
  const said = await deps.hub
    .call(machine.id, { op: "computer.usage" }, { timeoutMs: USAGE_TIMEOUT_MS })
    .catch(() => null);
  // The computer's word: checked before it reaches anyone.
  const cpu = share(said?.cpu);
  const memory = share(said?.memory);
  const memoryBytes = said?.memoryBytes;
  if (cpu === null || memory === null || typeof memoryBytes !== "number" || !(memoryBytes > 0)) return null;
  return { cpu, memory, memoryBytes };
}
