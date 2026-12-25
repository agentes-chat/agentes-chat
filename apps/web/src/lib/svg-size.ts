/**
 * Elements, each counted wherever it is drawn: about a second of the page's time. A drawing that holds more itself, such
 * as a map, may come to twice what it holds.
 */
const DRAWN_MOST = 100_000;
/** What an attribute points to in the file itself: `href="#a"`, `fill="url(#a)"`. */
const REFERENCE = /(?:^\s*|url\(\s*["']?)#([^\s"')]+)/g;
const decoded = (id: string) => {
  try {
    return decodeURIComponent(id);
  } catch {
    // A stray "%" is no escape.
    return id;
  }
};

/**
 * Whether an SVG comes to more than a page can draw: a part used ten times by one that is itself used ten times, and so
 * on, is a few hundred bytes and billions of shapes, which the browser draws on the page's own thread.
 */
export function drawsTooMuch(svg: string): boolean {
  // ponytail: a reference made in the drawing's own style sheet isn't followed; a page of its own would hold any.
  if (!/href|url\(/.test(svg)) return false;
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  // The first of an id written twice, which is the one drawn.
  const named = new Map(Array.from(root.querySelectorAll("[id]"), (el) => [el.id, el] as const).reverse());
  const sizes = new Map<Element, number>();
  const sizeOf = (el: Element): number => {
    const known = sizes.get(el);
    if (known !== undefined) return known;
    // One that leads back to itself isn't drawn again there.
    sizes.set(el, 0);
    let size = 1;
    for (const child of el.children) size += sizeOf(child);
    for (const { value } of el.attributes)
      for (const [, id = ""] of value.matchAll(REFERENCE)) {
        const used = named.get(id) ?? named.get(decoded(id));
        if (used) size += sizeOf(used);
      }
    sizes.set(el, size);
    return size;
  };
  try {
    return sizeOf(root) > Math.max(DRAWN_MOST, 2 * root.querySelectorAll("*").length);
  } catch {
    // Parts in parts past what this can follow.
    return true;
  }
}
