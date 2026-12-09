import type { KeyWrapper } from "@agenteschat/adapters";
import type { CustomDeps } from "../connectors/custom";
import type { ServerCatalog } from "../connectors/listing";
import type { IntegrationDeps } from "../integrations/apps";
import type { MailDeps } from "../mail/accounts";
import type { PluginDeps } from "../plugins/installs";
import type { SandboxDeps } from "../sandbox";
import type { VaultDeps } from "../vault/service";
import type { ActionDeps } from "../workspace-actions";
import { AGENT_READ_TOOL_NAMES, AGENT_TOOL_NAMES, registerAgentTools } from "./agent-tools";
import { APPROVAL_READ_TOOL_NAMES, APPROVAL_TOOL_NAMES, registerApprovalTools } from "./approval-tools";
import { CONNECTOR_READ_TOOL_NAMES, CONNECTOR_TOOL_NAMES, registerConnectorTools } from "./connector-tools";
import type { AppPrincipal } from "./grants";
import type { AppsToolDeps, RegisterTool } from "./tools";

/**
 * What the app's routes build from the server's configuration, handed to the area tools so each calls the engine with
 * the same dependencies its route does (ADR 0119 addendum of 2026-12-08). None: the tools that need it say so.
 */
export interface AppsAreaDeps {
  /** Connectors and MCP servers by address (`connectorRoutes`, `customConnectorRoutes`). */
  custom: CustomDeps;
  /** What the connector catalog offers on this server. */
  catalog: ServerCatalog;
  composioCallsPerMonth: number;
  /** Removes a connection as `DELETE …/connectors/{id}` does: at its provider and its GitHub App installs first. */
  disconnect: (userId: string, orgId: string, connectionId: string) => Promise<void>;
  mail: MailDeps;
  vault: VaultDeps;
  plugins: PluginDeps;
  integrations: IntegrationDeps;
  /** The action cards' deps (`actionRoutes`); their hub and mail also delete an agent for good. */
  cards: ActionDeps;
  sandbox: SandboxDeps | null;
  keyWrappers: KeyWrapper[];
}

/** The area tools, one per area, in the order `tools/list` shows them. */
export const AREA_TOOL_NAMES = [...AGENT_TOOL_NAMES, ...CONNECTOR_TOOL_NAMES, ...APPROVAL_TOOL_NAMES] as const;
/** The area tools a read-only connection gets. */
export const AREA_READ_TOOL_NAMES = [
  ...AGENT_READ_TOOL_NAMES,
  ...CONNECTOR_READ_TOOL_NAMES,
  ...APPROVAL_READ_TOOL_NAMES,
] as const;
export type AreaToolName = (typeof AREA_TOOL_NAMES)[number];

const REGISTRARS = [registerAgentTools, registerConnectorTools, registerApprovalTools];

export function registerAreaTools(deps: AppsToolDeps, p: AppPrincipal, tool: RegisterTool) {
  for (const register of REGISTRARS) register(deps, p, tool);
}
