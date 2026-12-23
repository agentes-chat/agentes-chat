import { expect, test } from "bun:test";
import { facePileFace } from "../src/ui/face-pile";

test("a face pile as the web's stack: each face 6 over the one before it, 4 at 20 and under, ringed in its ground", () => {
  // The first face: ringed, and its ring outside it, so the pile takes the faces' room alone.
  expect(facePileFace(22, "#fff", 0)).toEqual({ borderWidth: 2, borderColor: "#fff", borderRadius: 8.6, margin: -2 });
  // The next: its ring and the one before it back, then 6 more.
  expect(facePileFace(22, "#fff", 1)).toMatchObject({ marginLeft: -8 });
  expect(facePileFace(18, "#000", 2)).toMatchObject({ borderWidth: 1.5, marginLeft: -5.5 });
  // At work: the ring starts past the aura (1.5 at 24), the faces as far over each other as ever.
  expect(facePileFace(24, "#000", 1, true)).toMatchObject({ borderWidth: 3.5, margin: -3.5, marginLeft: -9.5 });
});
