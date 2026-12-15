import { describe, expect, test } from "bun:test";
import { rosterMarks } from "../src/lib/call-roster";

const person = { kind: "person" as const, voice: null, micOn: true, cameraOn: false, screenOn: false };
const agent = { kind: "agent" as const, voice: "on" as const, micOn: false, cameraOn: false, screenOn: false };

describe("call roster marks", () => {
  test("nothing to mark: no marks, an empty voice slot", () => {
    expect(rosterMarks(person)).toEqual({ marks: [], voice: null });
    expect(rosterMarks(agent)).toEqual({ marks: [], voice: null });
  });

  test("a person's microphone off fills the voice slot; an agent's never does (agents speak when they answer)", () => {
    expect(rosterMarks({ ...person, micOn: false }).voice).toBe("micOff");
    expect(rosterMarks({ ...agent, micOn: false }).voice).toBeNull();
  });

  test("an agent out of voice time, or stopped from speaking", () => {
    expect(rosterMarks({ ...agent, voice: "capped" }).voice).toBe("capped");
    expect(rosterMarks({ ...agent, quiet: true }).voice).toBe("quiet");
    expect(rosterMarks({ ...agent, voice: "capped", quiet: true }).voice).toBe("capped");
  });

  test("hand, screen, camera and muted for me, in that order", () => {
    const all = rosterMarks({ ...person, hand: 1, screenOn: true, cameraOn: true, micOn: false }, true);
    expect(all).toEqual({ marks: ["hand", "screen", "camera", "silenced"], voice: "micOff" });
    expect(rosterMarks({ ...person, hand: null }).marks).toEqual([]);
  });

  test("outside the call, from the server alone: only an agent's voice time", () => {
    expect(rosterMarks({ kind: "agent", voice: "capped" })).toEqual({ marks: [], voice: "capped" });
    expect(rosterMarks({ kind: "person", voice: null })).toEqual({ marks: [], voice: null });
  });
});
