import { readlinkSync } from "node:fs";

/**
 * The env a turn's CLI runs with for the turn's zone (`BrainTurnRequest.timeZone`): `TZ`, so the date its system
 * prompt states and every `date` its shell runs fall on the person's day. The computer's own zone follows its egress
 * (where its browser's sites see it) unless a person chose one (`RunnerConfig.timeZone`), and can be a day ahead of the
 * person or behind. An unknown zone sets nothing.
 */
/** The computer's own clock zone, as /etc/localtime names it (Linux, macOS), else the runner's; null: unknown. */
export function systemZone(): string | null {
  let zone: string | undefined;
  try {
    zone = readlinkSync("/etc/localtime").match(/zoneinfo\/(.+)$/)?.[1];
  } catch {
    // No /etc/localtime (Windows).
  }
  return turnZoneEnv(zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone).TZ ?? null;
}

export function turnZoneEnv(zone: unknown): Record<string, string> {
  if (typeof zone !== "string" || zone.length > 64 || !/^[A-Za-z][\w+/-]*$/.test(zone)) return {};
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    return {};
  }
  return { TZ: zone };
}
