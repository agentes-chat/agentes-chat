import { expect, test } from "bun:test";
import type { AiRouting, AiStatus } from "../src/api/types";
import { routingLineOf } from "../src/lib/routing";

/** "Quem escolhe os agentes" (ADR 0074): the line on who picks them now, on the web and the phone. */
const line = (routing: Partial<AiRouting>) =>
  routingLineOf(
    { any: true, routing: { by: "rules", mine: "rules", model: null, noSmallModel: null, ...routing } } as AiStatus,
    (id) => (id === "claude-haiku-5-5" ? "Claude Haiku 5.5" : null),
  );

test("the default key's provider with no small model is named, a workspace's own endpoint is not", () => {
  expect(line({ noSmallModel: "minimax" })).toEqual({ key: "routing.by.noSmall", params: { provider: "MiniMax" } });
  // It read "custom não tem um modelo pequeno para isso".
  expect(line({ noSmallModel: "custom" })).toEqual({ key: "routing.by.rules", params: {} });
  expect(line({ by: "model", model: "claude-haiku-5-5" })).toEqual({
    key: "routing.by.model",
    params: { model: "Claude Haiku 5.5" },
  });
});
