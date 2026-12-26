import { and, desc, eq, gt, isNull, schema } from "@agenteschat/db";
import type { AppPrincipal } from "../apps/grants";
import { personAgentDmKey } from "../dms";
import { NotFoundError } from "../errors";
import { fitted, sayingOf } from "./saying";
import { type PockonDeps, pockonAgents } from "./service";
import { pockonClock } from "./when";

const ASKED_CHARS = 400;
/** How far back the last answer is looked for: what is between is the app's own (notices, cards). */
const LOOK_BACK = 20;

/** The last words between the person and an agent in their conversation, wherever they were said. */
export async function lastWithPockon(deps: Pick<PockonDeps, "db">, p: AppPrincipal, agentId: string) {
  const { messages: m, channels: c } = schema;
  const { agents } = await pockonAgents(deps.db, p);
  if (!agents.some((a) => a.id === agentId)) {
    throw new NotFoundError("This agent can't talk to you from the gadget", "pockon.agent_unavailable");
  }
  const none = { asked: "", text: "", more: false, at: null };
  const [dm] = await deps.db
    .select({ id: c.id })
    .from(c)
    .where(and(eq(c.orgId, p.orgId), eq(c.dmKey, personAgentDmKey(p.userId, agentId))));
  if (!dm) return none;
  const here = and(eq(m.orgId, p.orgId), eq(m.channelId, dm.id), isNull(m.threadId), isNull(m.deletedAt));
  const [asked] = await deps.db
    .select({ body: m.body, at: m.createdAt })
    .from(m)
    .where(and(here, eq(m.authorUserId, p.userId)))
    .orderBy(desc(m.createdAt))
    .limit(1);
  const after = await deps.db
    .select({ body: m.body, meta: m.meta, at: m.createdAt })
    .from(m)
    .where(and(here, eq(m.authorAgentId, agentId), asked ? gt(m.createdAt, asked.at) : undefined))
    .orderBy(desc(m.createdAt))
    .limit(LOOK_BACK);
  const said = after.find((x) => x.body && sayingOf(x.meta) === "reply");
  const last = said ?? asked;
  if (!last) return none;
  const words = [...(asked?.body ?? "")];
  return fitted({
    asked: words.length > ASKED_CHARS ? `${words.slice(0, ASKED_CHARS).join("").trimEnd()}…` : words.join(""),
    text: said?.body ?? "",
    more: false,
    at: (await pockonClock(deps.db, p.orgId, p.userId))(last.at),
  });
}
