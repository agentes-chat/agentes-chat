/**
 * Everything watched for coming on screen stands `away` px past the edge of the list that scrolls it, as a browser
 * answers there: the list cuts its rows before the window does, so only a margin around the list itself reaches them.
 * Returns what puts the DOM's own observer back.
 */
export function pastListEdge(away: number) {
  const native = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(
      private readonly answer: IntersectionObserverCallback,
      private readonly options: IntersectionObserverInit = {},
    ) {}
    observe(target: Element) {
      const { root, rootMargin = "0px" } = this.options;
      const room = root?.contains(target) ? Number.parseInt(rootMargin, 10) : 0;
      this.answer([{ isIntersecting: away <= room, target } as IntersectionObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
    takeRecords = () => [];
  } as unknown as typeof IntersectionObserver;
  return () => {
    globalThis.IntersectionObserver = native;
  };
}
