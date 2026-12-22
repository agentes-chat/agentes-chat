import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chatScreenSource } from "./chat-screen-source";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("a conversation's rows say each thing once", () => {
  test("the agent's role is in the bar under its name in a DM, never on a turn's line", () => {
    expect(src("features/chat/MessageRow.tsx")).not.toMatch(/agent\?\.role/);
    expect(src("features/chat/look.ts")).toContain("names: !dm");
    expect(chatScreenSource()).toContain("dir.agentById.get(dmAgentId)?.role || undefined");
  });
});
