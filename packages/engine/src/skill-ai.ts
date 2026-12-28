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

const record = (json: unknown) =>
  json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : null;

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
    const answer = await answerOnPlan({ db: context.db, hub: context.plans }, who.orgId, person, {
      system,
      prompt,
      schema,
    }).catch(() => "failed" as const);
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
