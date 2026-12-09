import { z } from "zod";
import { ADMIN_FIELDS, ADMIN_TOOL_NAMES, registerAdminTools } from "./admin-tools";
import { COMPUTER_FIELDS, COMPUTER_TOOL_NAMES, registerComputerTools } from "./computer-tools";
import type { AppPrincipal } from "./grants";
import { INBOX_FIELDS, INBOX_TOOL_NAMES, registerInboxTools } from "./inbox-tools";
import { KNOWLEDGE_FIELDS, KNOWLEDGE_TOOL_NAMES, registerKnowledgeTools } from "./knowledge-tools";
import type { AppsToolDeps, RegisterTool } from "./tools";
import { registerWorkTools, WORK_FIELDS, WORK_READ_TOOL_NAMES, WORK_TOOL_NAMES } from "./work-tools";

/**
 * The parity tools (ADR 0119 addendum on parity): one tool per area of the web app, each with an `action` enum, so
 * a connected app does what the person does in agentes.chat with the same permission. Each area registers here, in
 * the order `tools/list` shows them.
 */
const REGISTRARS = [
  registerWorkTools,
  registerKnowledgeTools,
  registerAdminTools,
  registerComputerTools,
  registerInboxTools,
] as const;

/** Each area tool's fields, by tool: what `describe_actions` answers instead of `tools/list` carrying them. */
const AREA_FIELDS = {
  work: WORK_FIELDS,
  knowledge: KNOWLEDGE_FIELDS,
  workspace_admin: ADMIN_FIELDS,
  computers: COMPUTER_FIELDS,
  inbox: INBOX_FIELDS,
} as const;

export const AREA_TOOL_NAMES = [
  ...WORK_TOOL_NAMES,
  ...KNOWLEDGE_TOOL_NAMES,
  ...ADMIN_TOOL_NAMES,
  ...COMPUTER_TOOL_NAMES,
  ...INBOX_TOOL_NAMES,
  "describe_actions",
] as const;

export type AreaToolName = (typeof AREA_TOOL_NAMES)[number];

/** The area tools a read-only connection lists, in `tools/list` order. */
export const AREA_READ_TOOL_NAMES = [...WORK_READ_TOOL_NAMES, "describe_actions"] as const;

export function registerAreaTools(deps: AppsToolDeps, p: AppPrincipal, tool: RegisterTool) {
  for (const register of REGISTRARS) register(deps, p, tool);

  const tools = Object.keys(AREA_FIELDS) as [keyof typeof AREA_FIELDS, ...(keyof typeof AREA_FIELDS)[]];
  tool(
    "describe_actions",
    {
      scope: "read",
      title: "Describe an area tool's fields",
      description:
        "Returns the fields the actions of work, knowledge, workspace_admin, computers or inbox take inside their fields object, as JSON Schema, with each field's type and limits.",
      input: z.object({ tool: z.enum(tools) }).strict(),
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (args) => ({ tool: args.tool, fields: z.toJSONSchema(AREA_FIELDS[args.tool], { unrepresentable: "any" }) }),
  );
}
