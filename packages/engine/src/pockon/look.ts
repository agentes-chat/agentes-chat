import { type Database, eq, schema } from "@agenteschat/db";
import { accentSky } from "@agenteschat/tokens/accent";
import { gradientOf, isHexColor } from "@agenteschat/ui/agent/engine";

/**
 * How an agent is drawn on a gadget, as the apps draw it now. A preset goes by its name; a color of one's own, and
 * `sky` in a workspace with an accent (ADR 0193), go with the two `ends` they are drawn from.
 */
export async function pockonLooks(db: Database, orgId: string) {
  const { organizations: o } = schema;
  const [org] = await db.select({ accent: o.accent }).from(o).where(eq(o.id, orgId)).limit(1);
  const sky = org?.accent ? accentSky(org.accent) : null;
  return (appearance: unknown) => {
    const look = appearance as Record<string, string> | null;
    const color = look?.color ?? "sky";
    const ends = color === "sky" ? sky : isHexColor(color) ? gradientOf(color) : null;
    return { color, eyes: look?.eyes ?? "round", accessory: look?.accessory ?? "none", ...(ends && { ends }) };
  };
}
