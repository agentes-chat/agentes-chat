import {
  AGENT_ARROW,
  CURSOR_MARKS,
  type CursorSpot,
  cursorTagFlips,
  cursorTagLifts,
  glideMs,
  glidePoint,
  glideStart,
  pixelCells,
} from "@agenteschat/client";
import { actionTone } from "@agenteschat/ui/agent/engine";
import style from "../../web/src/components/browser/agent-cursor.css?inline";

type Gesture = "click" | "type" | "read" | "up" | "down";
type Move = { target: HTMLElement | null; gesture: Gesture; stay: boolean };
/** How long it rests where it last acted: about a turn of the agent's, so whoever is at work stays in sight. */
const REST_MS = 9_000;

/**
 * The web app's cursor, drawn in the same closed shadow tree as the takeover button. It retells what the agent did and
 * never holds an action back: when several steps come at once it goes through them faster. `place`: this agent's among
 * those on the page, so two of them never start on the same spot.
 */
export function pageCursor(root: ShadowRoot, name: string, face: HTMLCanvasElement, color: string, place = 0) {
  const css = new CSSStyleSheet();
  css.replaceSync(style);
  root.adoptedStyleSheets = [css];
  const layer = document.createElement("span");
  layer.className = "brw-cur-layer";
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = `position:fixed;inset:0;pointer-events:none;--cursor:${actionTone(color)};--site-paper:white;--text-xs:12px;--space-1:4px;font-family:system-ui,sans-serif;direction:ltr`;
  const pointer = document.createElement("span");
  const who = document.createElement("span");
  who.className = "brw-cur__who";
  const portrait = document.createElement("span");
  portrait.className = "brw-cur__face";
  const small = document.createElement("canvas");
  small.width = small.height = face.width;
  small.getContext("2d")?.drawImage(face, 0, 0);
  small.className = "brw-cur__look";
  portrait.append(small);
  const label = document.createElement("b");
  label.textContent = name;
  who.append(portrait, label);
  const pixels = (rows: readonly string[]) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", String(rows[0]?.length || 0));
    svg.setAttribute("height", String(rows.length));
    svg.setAttribute("shape-rendering", "crispEdges");
    for (const { x, y, kind } of pixelCells(rows)) {
      const cell = document.createElementNS(svg.namespaceURI, "rect");
      cell.setAttribute("x", String(x));
      cell.setAttribute("y", String(y));
      cell.setAttribute("width", "1.02");
      cell.setAttribute("height", "1.02");
      cell.setAttribute("class", `brw-cur__${kind}`);
      svg.append(cell);
    }
    return svg;
  };
  const arrow = pixels(AGENT_ARROW);
  arrow.classList.add("brw-cur__arrow");
  const mark = document.createElement("span");
  pointer.append(arrow, mark, who);
  layer.append(pointer);
  root.append(layer);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0;
  let timer = 0;
  let previous: CursorSpot | null = null;
  let ring: HTMLElement | undefined;
  /** Around the field it writes in, from the moment the text is there: the arrow may still be on its way. */
  const outline = document.createElement("span");
  outline.style.cssText =
    "position:absolute;left:0;top:0;border:2px solid var(--cursor);border-radius:10px;box-sizing:border-box;opacity:0;transition:opacity .2s";
  layer.prepend(outline);
  let waiting: Move[] = [];
  let moving = false;
  const stop = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    ring?.remove();
    outline.style.opacity = "0";
    moving = false;
  };
  const clear = () => {
    stop();
    waiting = [];
    layer.style.display = "none";
  };
  clear();
  function point(target: HTMLElement | null, gesture: Gesture, stay = false) {
    waiting.push({ target, gesture, stay });
    // Nobody sees a page behind another, and it draws no frames: only the last place counts when it comes forward.
    if (document.hidden) {
      stop();
      waiting = waiting.slice(-1);
    }
    if (!moving) next();
  }
  function next() {
    const move = waiting.shift();
    if (!move) return;
    const { target, gesture, stay } = move;
    stop();
    moving = true;
    const scrolling = gesture === "up" || gesture === "down";
    const icon = gesture === "type" ? "caret" : scrolling ? "scroll" : undefined;
    mark.className = icon ? `brw-cur__mark is-${icon}` : "";
    mark.replaceChildren(...(icon ? [pixels(CURSOR_MARKS[icon])] : []));
    mark.style.rotate = gesture === "up" ? "180deg" : "";
    const start = performance.now();
    const w = Math.max(1, innerWidth);
    const h = Math.max(1, innerHeight);
    const home = { x: 0.86 - (place % 3) * 0.09, y: 0.3 + (place % 5) * 0.12 };
    const position = () => {
      const rect = target?.getBoundingClientRect();
      if (
        rect &&
        (!target?.isConnected ||
          !rect.width ||
          !rect.height ||
          rect.bottom <= 0 ||
          rect.top >= innerHeight ||
          rect.right <= 0 ||
          rect.left >= innerWidth)
      )
        return null;
      return rect
        ? {
            x: Math.min(innerWidth - 12, Math.max(0, rect.left + rect.width * 0.78)) / w,
            y: Math.min(innerHeight - 18, Math.max(0, rect.top + rect.height * 0.68)) / h,
          }
        : previous && !scrolling
          ? previous
          : home;
    };
    // The control may be gone by the time its turn comes, as a button that closed its own dialog.
    const end = position() ?? previous ?? home;
    const from = glideStart(previous, end);
    const distance = Math.hypot(end.x - from.x, ((end.y - from.y) * h) / w);
    const duration =
      reduced.matches || document.hidden || distance < 0.005 ? 0 : glideMs(distance) / (1 + waiting.length);
    pointer.className = "brw-cur";
    let lastPosition = "";
    const draw = () => {
      if (!root.host.isConnected) return clear();
      const dest = position() ?? end;
      const progress = duration ? Math.min(1, (performance.now() - start) / duration) : 1;
      previous = progress < 1 ? glidePoint(from, dest, progress, h / w) : dest;
      if (gesture === "type" && target) {
        const box = target.getBoundingClientRect();
        outline.style.width = `${box.width + 8}px`;
        outline.style.height = `${box.height + 8}px`;
        outline.style.transform = `translate(${box.left - 4}px,${box.top - 4}px)`;
        outline.style.opacity = box.width && box.height ? "1" : "0";
      }
      const x = Math.round(previous.x * w);
      const y = Math.round(previous.y * h);
      const transform = `translate(${x}px,${y}px)`;
      if (lastPosition !== transform) {
        lastPosition = transform;
        pointer.style.transform = transform;
        pointer.style.left = pointer.style.top = "0";
        pointer.classList.toggle("is-flip", cursorTagFlips(x, innerWidth));
        pointer.classList.toggle("is-lift", cursorTagLifts(y, innerHeight));
      }
      if (progress < 1 || (stay && !waiting.length)) {
        frame = requestAnimationFrame(draw);
        if (progress === 1) moving = false;
        return;
      }
      if (gesture === "click" && !reduced.matches) {
        ring = document.createElement("span");
        ring.className = "brw-cur-ring";
        ring.style.left = `${x}px`;
        ring.style.top = `${y}px`;
        layer.append(ring);
        pointer.classList.add("is-press");
      }
      const rest = () => {
        pointer.classList.remove("is-press");
        moving = false;
        if (waiting.length) return next();
        outline.style.opacity = "0";
        pointer.classList.add("is-idle");
        timer = window.setTimeout(clear, REST_MS);
      };
      timer = window.setTimeout(rest, waiting.length ? 70 : gesture === "click" ? 180 : 500);
    };
    layer.style.display = "block";
    draw();
    // Even if the worker is interrupted, a decision never owns the page indefinitely.
    if (stay) timer = window.setTimeout(clear, 600_000);
  }
  const remove = () => {
    clear();
    layer.remove();
  };
  return { point, clear, remove };
}
