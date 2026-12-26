import { PAGE_FRAME_PATH, PAGE_SANDBOX } from "@agenteschat/client/lib/isolated-page";
import type { AppPageParts } from "@agenteschat/client/lib/workspace-app-page";
import { type CSSProperties, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ErrorState } from "@/components/Loading";

/** Where the document comes from. The catalog, which has no server, puts one of its own here. */
export const frameSource = { src: PAGE_FRAME_PATH };

/** How long the server's document may take to say it is there, and once the frame has loaded something. */
const MISSING_MS = 10_000;
const LOADED_MS = 1_000;
/** A page that goes is drawn anew, for one that loads itself again is meant to be. One that goes as it is drawn isn't. */
const STAYED_MS = 1_000;

interface PageFrameProps {
  ref: RefObject<HTMLIFrameElement | null>;
  /**
   * What is drawn: a whole document (`isolatedPage`), or an app's page in its parts. Another one is another frame. Null
   * while it is still being made: the frame loads meanwhile.
   */
  page: string | AppPageParts | null;
  title: string;
  className?: string;
  style?: CSSProperties;
  /** Only to look at: out of the tab order, with no scrollbar and nothing to press. */
  still?: boolean;
  /** Nothing is drawn: at first, for another page, for the same one anew, and where it doesn't come. */
  onBlank?: () => void;
  /** A document was handed over, and runs. */
  onHanded?: () => void;
  /** An app's page went somewhere else: whatever is there now is not it. */
  onLeft?: () => void;
}

/**
 * A page that isn't ours, sealed (ADR 0410 §1): an app's, a live block (ADR 0113), an agent's (ADR 0019). A sandbox with no
 * origin, whose empty document the server answers cut off from the network, and which is then handed the page. It reaches
 * this window by messages alone, which the caller hears from this frame's own window and weighs.
 */
export function PageFrame(props: PageFrameProps) {
  const { page } = props;
  const [drawn, setDrawn] = useState(page);
  const [opening, setOpening] = useState(0);
  if (page !== drawn) {
    setDrawn(page);
    if (drawn !== null) setOpening(opening + 1);
  }
  return <Sealed key={opening} {...props} onRetry={() => setOpening((now) => now + 1)} />;
}

/** One frame, for one page. */
function Sealed({
  ref,
  page,
  title,
  className,
  style,
  still,
  onBlank,
  onHanded,
  onLeft,
  onRetry,
}: PageFrameProps & { onRetry: () => void }) {
  const [missing, setMissing] = useState(false);
  const late = useRef<ReturnType<typeof setTimeout>>(undefined);
  const waits = useRef(false);
  const handedAt = useRef<number>(undefined);
  const loaded = useRef(false);
  const leaving = useRef(false);
  const app = page !== null && typeof page !== "string";

  const latest = useRef({ page, onBlank, onHanded, onRetry });
  latest.current = { page, onBlank, onHanded, onRetry };
  const hand = useCallback(() => {
    const { page, onHanded } = latest.current;
    if (!waits.current || handedAt.current !== undefined || typeof page !== "string") return;
    handedAt.current = performance.now();
    // The frame has no origin to name. Only it hears this: its window is the one spoken to.
    ref.current?.contentWindow?.postMessage({ html: page }, "*");
    onHanded?.();
  }, [ref]);

  /** What was handed over is there no more. */
  const gone = useCallback(() => {
    if (performance.now() - (handedAt.current ?? 0) > STAYED_MS) latest.current.onRetry();
    else setMissing(true);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new frame, and one that is taken away
  useLayoutEffect(() => latest.current.onBlank?.(), [missing]);

  // Before the frame's first word: it speaks as soon as it is in the document.
  useLayoutEffect(() => {
    const onMessage = ({ data, source }: MessageEvent) => {
      if (!ref.current || source !== ref.current.contentWindow) return;
      const said = (data as { agentesFrame?: unknown } | null)?.agentesFrame;
      if (said === "leaving") leaving.current = true;
      if (said !== "waiting") return;
      // Where a page may load itself again, this is what it gets: the empty document.
      if (handedAt.current !== undefined) return gone();
      clearTimeout(late.current);
      waits.current = true;
      hand();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [ref, hand, gone]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a page that was still being made, once it is there
  useEffect(hand, [page, hand]);

  // An app's page that doesn't start is told by its host, whatever the reason.
  useEffect(() => {
    if (app) return;
    late.current = setTimeout(() => setMissing(true), MISSING_MS);
    return () => clearTimeout(late.current);
  }, [app]);

  if (missing) return <ErrorState onRetry={still ? undefined : onRetry} />;
  return (
    <iframe
      ref={ref}
      src={frameSource.src}
      title={title}
      className={className}
      style={style}
      sandbox={PAGE_SANDBOX}
      referrerPolicy="no-referrer"
      tabIndex={still ? -1 : undefined}
      aria-hidden={still || undefined}
      scrolling={still ? "no" : undefined}
      onLoad={({ currentTarget }) => {
        const first = !loaded.current;
        loaded.current = true;
        if (app) {
          // None of the app's code ran before the first load. A second is a page that went somewhere else, whatever is there.
          if (first) currentTarget.contentWindow?.postMessage(page, "*");
          else onLeft?.();
        } else if (leaving.current && handedAt.current !== undefined) gone();
        else if (first && !waits.current) {
          clearTimeout(late.current);
          late.current = setTimeout(() => setMissing(true), LOADED_MS);
        }
      }}
    />
  );
}
