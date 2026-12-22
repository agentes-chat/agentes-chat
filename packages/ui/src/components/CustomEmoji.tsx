import { customEmojiCode } from "../custom-emoji";
import { cx } from "../cx";

/**
 * One of the workspace's own emoji (ADR 0329): its picture at the size of the words around it (`size` `large`: a tile
 * of its own, in Settings), its `:name:` as its text (copied, read aloud, shown while it loads). An animated GIF plays
 * as browsers play one.
 */
export function CustomEmoji({
  name,
  url,
  size = "inline",
  className,
}: {
  name: string;
  url: string;
  size?: "inline" | "large";
  className?: string;
}) {
  const code = customEmojiCode(name);
  return (
    <img
      className={cx("ac-custom-emoji", size === "large" && "ac-custom-emoji--large", className)}
      src={url}
      alt={code}
      title={code}
      loading="lazy"
      decoding="async"
      draggable={false}
    />
  );
}
