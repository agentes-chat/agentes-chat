import type { ReplyRef } from "@agenteschat/client";
import { quoteText } from "@agenteschat/client/lib/media";
import type { ReactNode } from "react";
import { type AccessibilityActionEvent, Platform, Pressable, StyleSheet, View } from "react-native";
import { Icon, type IconName, liquidHere, Text, TOOL_H, TOUCH, useTheme } from "@/ui";
import { ComposerBackdrop } from "@/ui/Composer";
import { composerGlass, quoteSurface } from "@/ui/field-surface";
import { RADIUS } from "@/ui/radius";
import { SPACE } from "@/ui/rhythm";
import { rippleOf } from "@/ui/ripple";
import { openLink } from "../links/open-link";
import { Face } from "../shared/Face";
import { useColors } from "../shared/hooks";
import { COMPACT_FACE, MSG_INSET, rowBodyInset } from "./logic";
import type { RowLook } from "./look";
import { useRowDirectory } from "./row-data";
import { useRowEnv } from "./row-env";

/** The quote's line (`styles.line`), and the reply bar's × glyph. */
const LINE = 20;
const X = 16;
const ANDROID = Platform.OS === "android";
/** The reply bar's side room, which the × pulls back on Android to sit at the bar's very end. */
const BAR_X = 10;

/**
 * What a reply answers (the web's `QuotedMessage`); a tap goes to the original. In one line, the face, the name and the
 * words; `block` (a page, ADR 0259, addendum of 2026-12-22), the name over a line of the words behind a thin rule, as
 * the quiet start of the message that answers it.
 */
export function QuoteLine({
  reply,
  onJump,
  ink,
  block = false,
}: {
  reply: ReplyRef;
  onJump?: (reply: ReplyRef) => void;
  /** On my solid bubble. */
  ink?: string;
  block?: boolean;
}) {
  const { t } = useRowEnv();
  const c = useColors();
  const dir = useRowDirectory();
  const color = ink ? { color: ink } : undefined;
  if (reply.deleted) {
    return (
      <Text variant="caption" tone="muted" style={[styles.gone, color]}>
        {t("channel.quoteGone")}
      </Text>
    );
  }
  const name = dir.nameOf(reply.author) || reply.authorName || t("mobile.chat.someone");
  const excerpt = quoteText(t, reply);
  // Someone else's post from an outside surface (`outsideQuotesOf`) has no message of ours: the line opens the post
  // there and its name the author's profile, when the service gave the post's address.
  const { url, authorUrl } = reply;
  return (
    <Pressable
      onPress={() => (url ? openLink(url) : onJump?.(reply))}
      disabled={!reply.messageId && !url}
      accessibilityRole={reply.messageId ? "button" : url ? "link" : "text"}
      accessibilityLabel={t("channel.quoteOf", { name, excerpt })}
      // A screen reader reads the line as one link: the profile, a nested press, is reachable only as an action.
      {...(authorUrl
        ? {
            accessibilityActions: [{ name: "profile", label: t("channel.openProfile", { name }) }],
            onAccessibilityAction: (e: AccessibilityActionEvent) => {
              if (e.nativeEvent.actionName === "profile") openLink(authorUrl);
            },
          }
        : {})}
      // A 20-point line: 12 above and below make the 44 a finger needs (the row under it keeps its own touches).
      hitSlop={{ top: (TOUCH - LINE) / 2, bottom: (TOUCH - LINE) / 2 }}
      style={({ pressed }) => [block ? styles.block : styles.line, pressed && styles.pressed]}
    >
      {block ? (
        <View style={[styles.rule, { backgroundColor: c.lineStrong }]} />
      ) : reply.author.id ? (
        <Face who={reply.author} size={16} live={false} />
      ) : null}
      <Text
        variant={block ? "footnote" : "caption"}
        tone={block ? "ink" : "ink2"}
        numberOfLines={1}
        style={[block ? styles.strong : styles.who, color]}
        {...(authorUrl ? { onPress: () => openLink(authorUrl), accessibilityRole: "link" as const } : {})}
      >
        {block ? name : `@${name}`}
      </Text>
      <Text
        variant={block ? "footnote" : "caption"}
        tone="muted"
        numberOfLines={1}
        style={[block ? undefined : styles.words, color]}
      >
        {excerpt}
      </Text>
    </Pressable>
  );
}

/** The middle of a compact row's face, where the curve to its quote starts. */
const FACE_MIDDLE = MSG_INSET + COMPACT_FACE / 2;

/** Where a line above a row starts: at the row's words. */
export const aboveInset = (look: RowLook) => rowBodyInset(look).left;

/**
 * The line above a row, joined to a compact row's face by a small curve; a row with no face beside its first line has
 * it at its words, no curve. A page has it inside the message (`QuoteLine`'s `block`).
 */
export function QuoteAbove({
  look,
  reply,
  onJump,
  gap,
}: {
  look: RowLook;
  reply: ReplyRef;
  /** It stands for its row: the row's gap goes above it. */
  gap: number;
  onJump?: (reply: ReplyRef) => void;
}) {
  const c = useColors();
  const start = aboveInset(look);
  return (
    <View style={[styles.above, { paddingLeft: start, marginTop: gap }]}>
      {look.faces && look.style === "compact" ? (
        <View style={[styles.curve, { left: FACE_MIDDLE - 1, width: start - FACE_MIDDLE - 4, borderColor: c.line2 }]} />
      ) : null}
      <QuoteLine reply={reply} onJump={onJump} />
    </View>
  );
}

/** Inside a bubble, on top of its words. */
export function QuotePlate({
  reply,
  onJump,
  ink,
}: {
  reply: ReplyRef;
  onJump?: (reply: ReplyRef) => void;
  ink?: string;
}) {
  const c = useColors();
  return (
    <View style={[styles.plate, { backgroundColor: ink ? `${ink}26` : c.sunken }]}>
      <QuoteLine reply={reply} onJump={onJump} {...(ink ? { ink } : {})} />
    </View>
  );
}

/** A reply or a selection in a live file, with its own cancel action at the end. */
export function ComposerQuote({ icon, text, children }: { icon: IconName; text: string; children: ReactNode }) {
  const theme = useTheme();
  const glass = composerGlass(liquidHere, theme);
  return (
    <View style={[styles.bar, quoteSurface(theme.colors, glass)]}>
      {glass ? <ComposerBackdrop radius={TOOL_H / 2} /> : null}
      <Icon name={icon} size={16} color={theme.colors.muted} />
      <Text variant="footnote" tone="ink2" numberOfLines={1} style={styles.barName}>
        {text}
      </Text>
      {children}
    </View>
  );
}

/**
 * "Replying to Ana" above the field. On Android the bar is a finger's target tall and the × a
 * Material icon button in that square at the bar's end, its press the system's round ripple: a touch outside a view's
 * box never reaches what is inside it there, so the slop past the bar was lost.
 */
export function QuoteBar({ name, onCancel }: { name: string; onCancel: () => void }) {
  const { t } = useRowEnv();
  const c = useColors();
  return (
    <ComposerQuote icon="replyTo" text={t("channel.replyingTo", { name })}>
      <Pressable
        onPress={onCancel}
        accessibilityRole="button"
        accessibilityLabel={t("channel.cancelReply")}
        // iOS: a 16-point ×, 14 around it makes the 44 a finger needs.
        hitSlop={ANDROID ? undefined : (TOUCH - X) / 2}
        android_ripple={rippleOf(c.ripple, { borderless: true, radius: 20 })}
        style={({ pressed }) => (ANDROID ? styles.xBox : pressed && styles.pressed)}
      >
        <Icon name="x" size={X} color={c.muted} />
      </Pressable>
    </ComposerQuote>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: LINE },
  // Two lines on a page, the rule at their start; never wider than a quote needs, so a short answer keeps its bubble.
  block: { alignSelf: "flex-start", maxWidth: "100%", paddingLeft: SPACE[3] },
  rule: { position: "absolute", left: 0, top: 3, bottom: 3, width: 2, borderRadius: 1 },
  strong: { fontWeight: "600" },
  pressed: { opacity: 0.6 },
  who: { flexShrink: 0, maxWidth: "50%", fontWeight: "600" },
  words: { flexShrink: 1 },
  gone: { fontStyle: "italic", lineHeight: 20 },
  above: { paddingRight: 16 },
  curve: {
    position: "absolute",
    top: 10,
    bottom: -3,
    borderTopWidth: 2,
    borderLeftWidth: 2,
    borderTopLeftRadius: 7,
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: TOOL_H,
    marginBottom: 6,
    paddingHorizontal: BAR_X,
  },
  // Android: the × in a finger's square at the bar's end (its side room pulled back), centered.
  xBox: { width: TOUCH, height: TOUCH, marginRight: -BAR_X, alignItems: "center", justifyContent: "center" },
  barName: { flex: 1, fontWeight: "600" },
  // One line on a plate: the plates' side room and the scale's item corner, as the other plates in the words.
  plate: { alignSelf: "stretch", paddingHorizontal: 12, paddingVertical: 6, borderRadius: RADIUS.md, marginBottom: 6 },
});
