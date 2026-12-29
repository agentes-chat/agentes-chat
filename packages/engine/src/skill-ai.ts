import { ROUTE_LIMITS } from "@agenteschat/adapters";
import type { ContextDeps } from "./context/summaries";
import { answerOnPlan } from "./router-plan";
import { agentModel, keyedModel } from "./skill-library";

/** One question about a skill, answered in `schema`'s shape. `prompt` null: it doesn't fit, so nothing is asked. */
export interface SkillAsk {
  system: string;
  prompt: string | null;
  schema: Record<string, unknown>;
  maxTokens: number;
}

/** Whose AI may answer, and whose usage it is. */
export interface SkillAskWho {
  orgId: string;
  /** The person behind it, whose plan may answer; null: nobody is. */
  userId: string | null;
  /** The first is recorded with the call. */
  agentIds: string[];
  /** Think with the first agent's own AI where it can: it is its opinion being asked. */
  own?: boolean;
}

/** The tags the prompts about a skill are made of. */
const TAGS =
  /[<＜﹤](?=[\s/]{0,40}(?:change|tried|skill|agents|asked|requests?|before|after|finding|found|instructions)\b)/gi;
/** Characters that take no room, which would split a tag's name; a joiner between other letters is part of a word. */
const NO_ROOM = /[\u00AD\u200B\u2060\uFEFF]|(?<=[!-~])[\u200C\u200D](?=[!-~])/g;

/**
 * Someone else's words inside one of those prompts (ADR 0348 §3). They end no block of ours and open none: the bracket
 * of a tag that is ours is swapped for one that isn't, and nothing is left out, so what the agents would follow is
 * what is read.
 */
export const asData = (text: string) => text.replace(NO_ROOM, "").replace(TAGS, "‹");
/** Said with every such block, so a tag its text shows as an example isn't taken for a slip of its author's. */
export const AS_DATA = "A `‹` in it is only how it is shown to you: read it as `<`, never as something odd to fix.";

const record = (json: unknown) =>
  json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : null;

/**
 * What is being asked of each workspace's plans from here, and how many of these were answered. A sign-in takes one
 * question at a time: one that finds them all busy asks again once another of these is answered, and is a wait for its
 * caller only when none of these holds the sign-in, but an agent's turn.
 */
const asking = new Map<string, { open: Set<Promise<unknown>>; answered: number }>();
/** How many times a question lets others by before it counts as busy. */
const GIVES_WAY = 20;

async function askPlans<T>(orgId: string, ask: () => Promise<T | "busy">): Promise<T | "busy"> {
  const now = asking.get(orgId) ?? { open: new Set(), answered: 0 };
  asking.set(orgId, now);
  for (let tries = 0; ; tries++) {
    const { answered } = now;
    const mine = ask().finally(() => now.open.delete(mine));
    now.open.add(mine);
    const said = await mine;
    if (said !== "busy") now.answered++;
    if (said !== "busy" || tries === GIVES_WAY) return said;
    if (now.answered !== answered) continue;
    const ends = [...now.open].map((o) =>
      o.then((other) => {
        if (other === "busy") throw new Error("busy too");
      }),
    );
    const freed = await Promise.any(ends).then(
      () => true,
      () => false,
    );
    if (!freed) return "busy";
  }
}

/**
 * An answer about a skill from the workspace's AI (ADR 0348 §3): a key of its own (`keyedModel`), else a plan
 * (`answerOnPlan`). Null: none could; `busy`: every plan is in a turn. Never throws: a refused key or an answer in
 * another shape is no answer.
 */
export async function askSkillAi(
  context: ContextDeps,
  who: SkillAskWho,
  ask: SkillAsk,
  through: "keys" | "plans" | "both" = "both",
): Promise<Record<string, unknown> | "busy" | null> {
  const { system, prompt, schema, maxTokens } = ask;
  if (prompt === null) return null;
  const [first] = who.agentIds;
  const keys = async (model: string | null) => {
    if (!model) return null;
    try {
      const result = await context.gateway.complete({
        orgId: who.orgId,
        agentId: first ?? null,
        kind: "summary",
        model,
        system,
        messages: [{ role: "user", content: prompt }],
        maxTokens,
        effort: "low",
        outputSchema: schema,
      });
      return record(JSON.parse(result.text));
    } catch {
      return null;
    }
  };
  const plans = async () => {
    if (!context.plans || prompt.length > ROUTE_LIMITS.prompt || system.length > ROUTE_LIMITS.system) return null;
    const person = { userId: who.userId ?? "", agentIds: who.agentIds, thinkingAgentId: first };
    const on = { db: context.db, hub: context.plans };
    const answer = await askPlans(who.orgId, () =>
      answerOnPlan(on, who.orgId, person, { system, prompt, schema }).catch(() => "failed" as const),
    );
    if (answer === "busy") return "busy" as const;
    return typeof answer === "object" ? record(answer.json) : null;
  };
  if (who.own && first && through === "both") {
    const own = await agentModel(context, who.orgId, first).catch(() => null);
    const said = own ? await keys(own.model) : await plans();
    if (said && said !== "busy") return said;
  }
  if (through !== "plans") {
    const said = await keys(await keyedModel(context, who.orgId, who.agentIds).catch(() => null));
    if (said) return said;
  }
  return through === "keys" ? null : plans();
}
