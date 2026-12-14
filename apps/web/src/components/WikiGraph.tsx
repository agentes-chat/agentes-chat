import type { WikiGraph } from "@agenteschat/client";
import { useWikiGraph } from "@agenteschat/client";
import {
  isImportedPage,
  type LabelSpot,
  labelWidth,
  layoutGraph,
  type Placed,
  placeLabels,
} from "@agenteschat/client/lib/wiki";
import { isZoomed, panBy, stepZoom, type ZoomView, zoomAt } from "@agenteschat/client/lib/zoom";
import { appearanceStyle, Button, EmptyState, PageHeader, Segmented } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";

export { layoutGraph, type Placed };

const GRAPH_H = 560;
/** The home's preview: drawn this tall, so its dots read at about their size in the full graph. */
const MINI_H = 200;
/** Screen px the full graph keeps clear: the filter over its top, the legend and zoom bar over its foot, a label's half at the sides. */
const ROOM = { top: 60, bottom: 60, side: 48 };
const FIT: ZoomView = { scale: 1, x: 0, y: 0 };
/** A dot's radius: bigger with more links. */
const dotRadius = (links: number) => 5 + Math.sqrt(links) * 2.4;

/**
 * The graph's drawing width for a box of `width` x `height` px, drawn `drawHeight` tall: the viewBox takes the box's
 * shape, so the drawing fills it instead of sitting letterboxed in a wide window or a phone's tall one, and the layout
 * spreads into the extra room.
 */
export function graphWidth(width: number, height: number, drawHeight = GRAPH_H) {
  if (!(width > 0 && height > 0)) return Math.round(drawHeight * (960 / GRAPH_H));
  return Math.round(Math.min(4, Math.max(0.5, width / height)) * drawHeight);
}

/** Pages linked to `slug` (both directions). */
export const neighborsOf = (graph: WikiGraph, slug: string) =>
  new Set(graph.edges.flatMap((e) => (e.from === slug ? [e.to] : e.to === slug ? [e.from] : [])));

type Filter = "all" | "agent" | "obsidian" | `folder:${string}`;

/**
 * "Grafo": pages and their links; hover lights the neighbors, click opens;
 * filter by who wrote them (agents), where they came from (Obsidian) or the
 * top folder. `mini`: the home's preview (no filters, no labels, not interactive).
 */
export function WikiGraphView({ onOpen, mini = false }: { onOpen?: () => void; mini?: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const graph = useWikiGraph(org.id, true);
  const [hover, setHover] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const data = graph.data;
  const filtered = useMemo<WikiGraph | null>(() => {
    if (!data) return null;
    if (filter === "all") return data;
    const keep = new Set(
      data.nodes
        .filter((n) =>
          filter === "agent"
            ? Boolean(n.agentId)
            : filter === "obsidian"
              ? isImportedPage(n.sourceType)
              : (n.folder.split("/")[0] || "") === filter.slice("folder:".length),
        )
        .map((n) => n.slug),
    );
    return {
      nodes: data.nodes.filter((n) => keep.has(n.slug)),
      edges: data.edges.filter((e) => keep.has(e.from) && keep.has(e.to)),
    };
  }, [data, filter]);
  const [el, setEl] = useState<SVGSVGElement | null>(null);
  const H = mini ? MINI_H : GRAPH_H;
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  const W = graphWidth(box.w, box.h, H);
  /** Screen px per drawing unit (the viewBox is drawn whole, centred). */
  const unit = box.w > 0 && box.h > 0 ? Math.min(box.w / W, box.h / H) : 1;
  const placed = useMemo(() => {
    if (!filtered) return [];
    const pad = mini
      ? undefined
      : { top: ROOM.top / unit, bottom: ROOM.bottom / unit, left: ROOM.side / unit, right: ROOM.side / unit };
    return layoutGraph(filtered, W, H, 240, pad);
  }, [filtered, W, H, unit, mini]);
  const [view, setView] = useState<ZoomView>(FIT);
  // A new layout (another filter, another size) opens fitted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on a new layout only
  useEffect(() => setView(FIT), [placed]);
  const stage = { w: W, h: H };
  // Pinch or Ctrl/⌘ + wheel zooms at the pointer, the wheel alone moves around (a canvas's keys, as in Figma). Native
  // and not passive: React's wheel listener can't keep the page from scrolling.
  const live = useRef({ W, H, unit, zoomed: false });
  live.current = { W, H, unit, zoomed: view.scale > 1 };
  useEffect(() => {
    if (!el || mini) return;
    const onWheel = (e: WheelEvent) => {
      const { W: w, H: h, unit: u, zoomed } = live.current;
      const zoom = e.ctrlKey || e.metaKey;
      // Fitted, the wheel alone is the page's.
      if (!zoom && !zoomed) return;
      e.preventDefault();
      const s = { w, h };
      if (zoom) {
        const r = el.getBoundingClientRect();
        const at = {
          x: (e.clientX - r.left - (r.width - w * u) / 2) / u,
          y: (e.clientY - r.top - (r.height - h * u) / 2) / u,
        };
        setView((v) => zoomAt(v, v.scale * Math.exp(-e.deltaY * 0.01), at, s, s));
      } else setView((v) => panBy(v, -e.deltaX / u, -e.deltaY / u, s, s));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [el, mini]);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (mini || e.button !== 0 || (e.target as Element).closest(".wiki-graph__node")) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    setPanning(true);
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = { id: d.id, x: e.clientX, y: e.clientY };
    setView((v) => panBy(v, (e.clientX - d.x) / unit, (e.clientY - d.y) / unit, stage, stage));
  };
  const onPointerUp = () => {
    drag.current = null;
    setPanning(false);
  };
  const degree = useMemo(() => {
    const out = new Map<string, number>();
    for (const e of filtered?.edges ?? []) {
      out.set(e.from, (out.get(e.from) ?? 0) + 1);
      out.set(e.to, (out.get(e.to) ?? 0) + 1);
    }
    return out;
  }, [filtered]);
  const at = useMemo(
    () => new Map(placed.map((p) => [p.slug, { x: p.x * view.scale + view.x, y: p.y * view.scale + view.y }])),
    [placed, view],
  );
  const near = filtered && hover ? neighborsOf(filtered, hover) : null;
  /** A label's size in drawing units: 12 screen px however big the box draws. */
  const font = 12 / unit;
  // Labels that fit, the hovered page's first, then its neighbours', then the most linked: none over another or a dot.
  const labels = useMemo(() => {
    if (mini || !filtered) return new Map<string, LabelSpot>();
    const lit = hover ? neighborsOf(filtered, hover) : null;
    const rank = (slug: string) => (slug === hover ? 2 : lit?.has(slug) ? 1 : 0);
    const order = [...filtered.nodes].sort(
      (a, b) =>
        rank(b.slug) - rank(a.slug) ||
        (degree.get(b.slug) ?? 0) - (degree.get(a.slug) ?? 0) ||
        a.title.localeCompare(b.title),
    );
    return placeLabels(
      order.flatMap((n) => {
        const p = at.get(n.slug);
        return p
          ? [
              {
                id: n.slug,
                ...p,
                r: dotRadius(degree.get(n.slug) ?? 0),
                width: labelWidth(n.title, font),
                always: n.slug === hover,
              },
            ]
          : [];
      }),
      W,
      H,
      font * (4 / 3),
    );
  }, [mini, filtered, at, degree, hover, W, H, font]);
  if (graph.isLoading) return mini ? null : <LoadingCards count={2} />;
  if (!data || !filtered) return mini ? null : <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />;
  if (data.nodes.length === 0)
    return mini ? null : (
      <EmptyState size="page" sky title={t("wiki.emptyTitle")}>
        {t("wiki.emptyViewer")}
      </EmptyState>
    );
  const folders = [...new Set(data.nodes.map((n) => n.folder.split("/")[0] || ""))].filter(Boolean).sort();
  const hasObsidian = data.nodes.some((n) => isImportedPage(n.sourceType));
  const hasAgents = data.nodes.some((n) => n.agentId);
  const zoomed = isZoomed(view, stage, stage);
  const zoomBy = (dir: 1 | -1) =>
    setView((v) => zoomAt(v, stepZoom(v.scale, dir, 1), { x: W / 2, y: H / 2 }, stage, stage));
  const open = (slug: string) => {
    onOpen?.();
    void navigate({ to: "/org/$orgId/wiki/$slug", params: { orgId: org.id, slug } });
  };
  const svg = (
    <svg
      ref={setEl}
      className="wiki-graph__svg"
      viewBox={`0 0 ${W} ${H}`}
      role={mini ? "presentation" : "img"}
      aria-label={mini ? undefined : t("wiki.graphLabel", { count: filtered.nodes.length })}
      aria-hidden={mini || undefined}
      data-panning={panning || undefined}
      data-zoomed={zoomed || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <g className="wiki-graph__edges">
        {filtered.edges.map((e) => {
          const a = at.get(e.from);
          const b = at.get(e.to);
          if (!a || !b) return null;
          const lit = hover !== null && (e.from === hover || e.to === hover);
          return (
            <line
              key={`${e.from}>${e.to}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              data-lit={lit || undefined}
              data-dim={(hover !== null && !lit) || undefined}
            />
          );
        })}
      </g>
      {filtered.nodes.map((node) => {
        const p = at.get(node.slug);
        if (!p) return null;
        const lit = hover === node.slug || near?.has(node.slug);
        const agent = node.agentId ? dir.agentById.get(node.agentId) : undefined;
        const r = dotRadius(degree.get(node.slug) ?? 0);
        const kind = isImportedPage(node.sourceType) ? "obsidian" : agent ? "agent" : "person";
        const label = labels.get(node.slug);
        if (mini) {
          return (
            <circle
              key={node.slug}
              className="wiki-graph__dot"
              data-kind={kind}
              cx={p.x}
              cy={p.y}
              r={r * 0.8}
              style={agent ? appearanceStyle(lookOf(agent)) : undefined}
            />
          );
        }
        return (
          // biome-ignore lint/a11y/useSemanticElements: an SVG node acting as a link
          <g
            key={node.slug}
            className="wiki-graph__node"
            data-kind={kind}
            data-lit={lit || undefined}
            data-dim={(hover !== null && !lit) || undefined}
            data-agent={agent ? "" : undefined}
            style={agent ? appearanceStyle(lookOf(agent)) : undefined}
            transform={`translate(${p.x} ${p.y})`}
            role="link"
            tabIndex={0}
            aria-label={node.title}
            onPointerEnter={() => setHover(node.slug)}
            onPointerLeave={() => setHover(null)}
            onFocus={() => setHover(node.slug)}
            onBlur={() => setHover(null)}
            onClick={() => open(node.slug)}
            onKeyDown={(e) => {
              if (e.key === "Enter") open(node.slug);
            }}
          >
            <circle r={r} />
            {label && (
              // Its baseline: the box's top, then a line's ascent (12 px type on a 16 px line).
              <text x={label.x - p.x} y={label.top - p.y + font * 1.05} fontSize={font} textAnchor="middle">
                {node.title}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
  if (mini) return svg;
  const chips: [Filter, string][] = [
    ["all", t("wiki.allPages")],
    ...(hasAgents ? ([["agent", t("wiki.graphAgents")]] as [Filter, string][]) : []),
    ...(hasObsidian ? ([["obsidian", t("wiki.legend.imported")]] as [Filter, string][]) : []),
    ...folders.map((f) => [`folder:${f}`, f] as [Filter, string]),
  ];
  return (
    <section className="wiki-graph" aria-label={t("wiki.graph")}>
      <PageHeader title={t("wiki.graph")} meta={t("wiki.graphText")} />
      <div className="wiki-graph__box">
        <Segmented
          size="sm"
          className="wiki-graph__filter"
          label={t("wiki.graphFilter")}
          value={filter}
          onValueChange={setFilter}
          options={chips.map(([value, label]) => ({ value, label }))}
        />
        {svg}
        <div className="wiki-graph__foot">
          <p className="wiki-graph__legend" aria-hidden="true">
            <span data-kind="person">{t("wiki.legend.people")}</span>
            {hasAgents && <span data-kind="agent">{t("wiki.legend.agents")}</span>}
            {hasObsidian && <span data-kind="obsidian">{t("wiki.legend.imported")}</span>}
          </p>
          <div className="wiki-graph__zoom ac-acts" role="toolbar" aria-label={t("files.zoom.toolbar")}>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="dash"
              aria-label={t("files.zoom.out")}
              disabled={!zoomed}
              onClick={() => zoomBy(-1)}
            />
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="plus"
              aria-label={t("files.zoom.in")}
              onClick={() => zoomBy(1)}
            />
            <Button size="sm" variant="ghost" disabled={!zoomed} onClick={() => setView(FIT)}>
              {t("files.zoom.fit")}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
