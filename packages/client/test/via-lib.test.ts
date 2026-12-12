import { describe, expect, test } from "bun:test";
import { askedBy } from "../src/lib/via";

describe("askedBy", () => {
  test("the person behind an agent's send_dm or post_message", () => {
    expect(askedBy({ agentDm: { fromChannelId: "c1", byUserId: "u1" } })).toBe("u1");
    expect(askedBy({ postedFrom: { fromChannelId: "c1", byUserId: "u2" } })).toBe("u2");
  });

  test("no one when the server named no one", () => {
    expect(askedBy(null)).toBeNull();
    expect(askedBy({})).toBeNull();
    expect(askedBy({ agentDm: { fromChannelId: "c1" } })).toBeNull();
    expect(askedBy({ postedFrom: { byUserId: 3 } })).toBeNull();
    expect(askedBy({ agentDm: "u1" })).toBeNull();
  });
});
