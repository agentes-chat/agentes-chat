import type { Config } from "@agenteschat/config";
import type { Database } from "@agenteschat/db";
import {
  addHostComputer,
  createOrganization,
  ForbiddenError,
  needsWorkspaceAllowance,
  workspaceCreationClosed,
} from "@agenteschat/engine";
import { workspacePolicy } from "./auth";

/**
 * A workspace as the app makes one for a person (ADR 0078, 0079): with this server's rules for who may have one and
 * whether it waits for a plan (`ALLOW_WORKSPACE_CREATION` off: only the installation's owner makes one), its onboarding open, and this server's own computer where agents run on it.
 */
export async function newWorkspace(
  db: Database,
  config: Config,
  userId: string,
  input: Parameters<typeof createOrganization>[2],
) {
  if (await workspaceCreationClosed(db, userId, workspacePolicy(config)))
    throw new ForbiddenError("Creating workspaces is turned off on this server", "org.create_disabled");
  const made = await createOrganization(db, userId, input, {
    holdForPayment: config.BILLING_HOLD_NEW_WORKSPACES,
    needsAllowance: await needsWorkspaceAllowance(db, userId, workspacePolicy(config)),
    onboarding: true,
  });
  if (!made.existing && config.HOST_COMPUTER_TOKEN) await addHostComputer(db, made.organization.id);
  return made;
}
