/**
 * A widget's ground coming in and going (ADR 0310 §3): on a board a widget with a look rests in the standard card, and
 * its ground fills the card in 2 px cells on a 4 × 4 Bayer order, eight steps over 240 ms, when someone points at it,
 * focuses it with the keyboard or opens it; leaving runs it back from wherever it got to. Its ink turns halfway. Under
 * reduced motion it changes at once. The steps are written on the ground's element as they go, so the card renders
 * again only when its ink turns.
 */
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { bayerAt } from "../sky/math";

/** Steps from the standard card to the look: each lights two of the sixteen cells. */
export const GROUND_STEPS = 8;
/** One step's time: eight make 240 ms. */
export const GROUND_STEP_MS = 30;

const masks = new Map<number, string>();

/**
 * The cells lit at `step` (1 to 7) as a mask: an 8 px tile holding the 4 × 4 order once, each cell 2 px. Null at 0 (no
 * cell) and at 8 (all of them, no mask).
 */
export function groundMask(step: number): string | null {
  if (step <= 0 || step >= GROUND_STEPS) return null;
  const hit = masks.get(step);
  if (hit) return hit;
  let cells = "";
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 4; x++)
      if (bayerAt(x, y) < step / GROUND_STEPS) cells += `<rect x="${x * 2}" y="${y * 2}" width="2" height="2"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" shape-rendering="crispEdges">${cells}</svg>`;
  const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  masks.set(step, url);
  return url;
}

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Writes a step on the ground: hidden at 0, masked between, whole at 8. */
function paint(el: HTMLElement, step: number) {
  el.dataset.step = String(step);
  const mask = groundMask(step) ?? "";
  el.style.setProperty("mask-image", mask);
  el.style.setProperty("-webkit-mask-image", mask);
}

/**
 * Drives a ground toward its look (`want`) or away from it, a step every 30 ms, and says when its ink has turned
 * (`true` from step 4 on). `live` false: no ground (no look), nothing runs.
 */
export function useGroundDither(ground: RefObject<HTMLElement | null>, live: boolean, want: boolean): boolean {
  const step = useRef(want ? GROUND_STEPS : 0);
  const [lit, setLit] = useState(want);
  useLayoutEffect(() => {
    const el = ground.current;
    if (!live || !el) return;
    const target = want ? GROUND_STEPS : 0;
    const go = (next: number) => {
      step.current = next;
      paint(el, next);
      setLit(next >= GROUND_STEPS / 2);
    };
    if (step.current === target || reduced()) {
      go(target);
      return;
    }
    const timer = setInterval(() => {
      const next = step.current + (target > step.current ? 1 : -1);
      go(next);
      if (next === target) clearInterval(timer);
    }, GROUND_STEP_MS);
    return () => clearInterval(timer);
  }, [ground, live, want]);
  return live && lit;
}
