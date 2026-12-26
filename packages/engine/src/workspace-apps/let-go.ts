/** What the computers of a workspace let go of for its apps, before the workspace lets go of them. */
import type { MachineCaller } from "../machine-hub";
import { createFolderRemovals } from "./folder-records";
import type { OwedDeps } from "./owed";
import { createProfileRemovals } from "./visits/profiles";

/**
 * Asks those that are there, together, and comes back within `withinMs` whatever they say. What is left of the browser
 * profiles, each runner lets go of by itself once it hears that its computer was let go (ADR 0411 §7). What is left in the
 * agents' folders stays with their other files there, which no runner deletes by itself.
 */
export async function computersLetGo(
  { hub, ...deps }: Omit<OwedDeps, "machines"> & { hub?: Pick<MachineCaller, "call"> },
  orgId: string,
  withinMs: number,
): Promise<void> {
  if (!hub) return;
  const its = { ...deps, machines: hub };
  const all = [createProfileRemovals(its), createFolderRemovals(its)].map((one) => one.workOff(orgId, withinMs));
  // Each is asked with that limit, and nothing that forgets it holds up a workspace's end.
  await Promise.race([Promise.all(all), Bun.sleep(withinMs)]);
}
