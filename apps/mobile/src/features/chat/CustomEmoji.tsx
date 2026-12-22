import { useCustomEmoji } from "@agenteschat/client";
import { type CustomEmojiView, customEmojiNameOf, splitShortcodes } from "@agenteschat/ui/custom-emoji";
import { Image } from "expo-image";
import { useMemo } from "react";
import { appHeaders, useSessionCookie } from "@/lib/auth";
import { serverUrl } from "@/lib/server";
import { useOrgIdMaybe } from "@/providers/org";
import { useReducedMotion } from "@/ui/theme";

/**
 * One of the workspace's own emoji (ADR 0329) at `size` points, from our server with the session like every picture of
 * ours; an animated GIF plays, and holds still with reduced motion. Its `:name:` is what a screen reader says.
 */
export function CustomEmojiImage({ emoji, size }: { emoji: CustomEmojiView; size: number }) {
  const cookie = useSessionCookie();
  const reduced = useReducedMotion();
  const source = useMemo(
    () => ({ uri: `${serverUrl()}${emoji.url}`, headers: appHeaders(cookie ?? ""), cacheKey: `emoji:${emoji.url}` }),
    [emoji.url, cookie],
  );
  if (cookie === undefined) return null;
  return (
    <Image
      source={source}
      recyclingKey={source.cacheKey}
      contentFit="contain"
      autoplay={!reduced}
      cachePolicy="memory-disk"
      style={{ width: size, height: size }}
      accessible
      accessibilityLabel={`:${emoji.name}:`}
    />
  );
}

/**
 * A stored reaction as it shows, inside its pill's text: one of the workspace's own as its picture, else its words
 * (`emoji`: a unicode emoji, or the `:name:` of one deleted since).
 */
export function ReactionGlyph({ reaction, emoji, size }: { reaction: string; emoji: string; size: number }) {
  const orgId = useOrgIdMaybe();
  const name = customEmojiNameOf(reaction);
  return orgId && name ? <OwnReaction orgId={orgId} name={name} emoji={emoji} size={size} /> : emoji;
}

function OwnReaction({ orgId, name, emoji, size }: { orgId: string; name: string; emoji: string; size: number }) {
  const own = useCustomEmoji(orgId).byName.get(name);
  return own ? <CustomEmojiImage emoji={own} size={size} /> : emoji;
}

/** Whether words hold a `:name:` that may be one of the workspace's own (only those read the workspace's list). */
export const hasShortcode = (text: string) => text.includes(":") && splitShortcodes(text, () => true).length > 1;

/**
 * Plain words of a message with their `:name:` codes as the workspace's emoji, the size of the words; a name it
 * doesn't have stays as typed, and so does everything outside a workspace. Code never reaches here (`Spans` draws it
 * apart).
 */
export function ShortcodeWords({ text, size }: { text: string; size: number }) {
  const orgId = useOrgIdMaybe();
  return orgId ? <WorkspaceShortcodes orgId={orgId} text={text} size={size} /> : text;
}

function WorkspaceShortcodes({ orgId, text, size }: { orgId: string; text: string; size: number }) {
  const { byName } = useCustomEmoji(orgId);
  const parts = useMemo(() => splitShortcodes(text, (name) => byName.has(name)), [text, byName]);
  return (
    <>
      {parts.map((part, i) => {
        const own = part.name ? byName.get(part.name) : undefined;
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text, in order; they never move
        return own ? <CustomEmojiImage key={i} emoji={own} size={size} /> : part.text;
      })}
    </>
  );
}
