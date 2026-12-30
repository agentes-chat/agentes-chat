import { useRouterState } from "@tanstack/react-router";
import { useLayoutEffect, useState } from "react";
import { isVisibleInActivity } from "@/lib/activity-dom";

/**
 * Where the lowest header on screen that matches `selector` ends, in the window's px: what floats at the window's top
 * hangs from there, so the page's name and controls stay readable and free. Null with none on screen.
 */
export function useHeadBottom(selector: string) {
  const href = useRouterState({ select: (s) => s.location.href });
  const [bottom, setBottom] = useState<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another page brings other headers to measure
  useLayoutEffect(() => {
    const heads = () => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => isVisibleInActivity(el));
    const measure = () => {
      const bottoms = heads().map((h) => h.getBoundingClientRect().bottom);
      setBottom(bottoms.length ? Math.max(...bottoms) : null);
    };
    measure();
    // The pages' sheet too: a strip above it (an outage) moves the header without resizing it.
    const ro = new ResizeObserver(measure);
    for (const el of [...heads(), ...document.querySelectorAll(".shell__pages")]) ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [href, selector]);
  return bottom;
}
