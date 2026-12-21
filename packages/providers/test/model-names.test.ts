import { describe, expect, test } from "bun:test";
import { isNewerModel, modelLabelOf, newestClaudeModels, pricedModelOf } from "../src/catalog";

describe("modelLabelOf", () => {
  test("a catalog row's label without the maker wins", () => {
    expect(modelLabelOf("claude-opus-5-5")).toBe("Opus 5.5");
    expect(modelLabelOf("claude-opus-5-5", "Opus")).toBe("Opus 5.5");
    expect(modelLabelOf("gpt-6.2-sol")).toBe("GPT-6.2 Sol");
  });

  test("a Claude id with no row is read off the id, its variant and date cut", () => {
    expect(modelLabelOf("claude-opus-9-1")).toBe("Opus 9.1");
    expect(modelLabelOf("claude-opus-9-1[1m]")).toBe("Opus 9.1");
    expect(modelLabelOf("claude-zephyr-9-20271001")).toBe("Zephyr 9");
    expect(modelLabelOf("claude-3-5-sonnet")).toBe("3.5 Sonnet");
    // Over what a CLI calls it: Claude Code names a model by its family alone.
    expect(modelLabelOf("claude-opus-9", "Opus")).toBe("Opus 9");
  });

  test("any other unknown id: what a CLI called it, else the id", () => {
    expect(modelLabelOf("zeta-large", "Zeta Large")).toBe("Zeta Large");
    expect(modelLabelOf("zeta-large")).toBe("zeta-large");
  });
});

describe("new Claude models", () => {
  test("a model with its own row is priced by it, never estimated", () => {
    expect(pricedModelOf("claude-opus-5-6")).toEqual({ id: "claude-opus-5-6", estimated: false });
    expect(pricedModelOf("claude-sonnet-5-6")).toEqual({ id: "claude-sonnet-5-6", estimated: false });
  });

  test("each family's newest model by its version numbers", () => {
    expect(newestClaudeModels().get("opus")).toBe("claude-opus-5-6");
    expect(newestClaudeModels()).toBe(newestClaudeModels());
    expect(isNewerModel("claude-opus-9", "claude-opus-5-6")).toBe(true);
    expect(isNewerModel("claude-opus-5-6", "claude-opus-5-6")).toBe(false);
  });
});
