import type { Agent } from "@agenteschat/client";
import { pickOne } from "../shared/PickerSheet";

/** Asks for one of these agents in a sheet, each by its face, name and handle: its id, or null. */
export const pickAgent = (title: string, agents: readonly Pick<Agent, "id" | "name" | "handle">[], value?: string) =>
  pickOne({
    title,
    value,
    options: agents.map(({ id, name, handle }) => ({
      key: id,
      label: name,
      labelLines: 0,
      sub: `@${handle}`,
      leading: { kind: "agent" as const, agentId: id },
    })),
  });
