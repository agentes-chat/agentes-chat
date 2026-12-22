import { previewBody } from "@agenteschat/client/lib/message-body";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native";
import type { AgentMode } from "@/agent/poses";
import { PressScale, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import type { ConversationRow } from "../chats/logic";
import { useChatOpener } from "../chats/split";
import { chatHref } from "../links/logic";
import { AgentFace } from "../shared/Face";
import { useSurface } from "../shared/parts";

/**
 * The right hand on Conversas (ADR 0137): one place to ask anything, under the bar on the sky, shaped as the
 * conversation's field ("Mensagem para Atlas", its face before it), fully round as that field is. It opens
 * its DM (starting one when there is none yet). It never carries a count or a dot: when the right hand answered and
 * you haven't read it, its last line takes the invitation's place, in the text's own color ("Atlas: deixei o
 * resumo na sua conversa"). It is never a row of Recentes nor a face on the pinned strip.
 */
export function RightHandAsk({
  row,
  onStart,
  faceMode = "idle",
}: {
  row: ConversationRow;
  onStart: (agentId: string) => void;
  /** The face's mode: asleep under the splash, it wakes as Conversas arrives (`useWake`). */
  faceMode?: AgentMode;
}) {
  const { t } = useTranslation();
  const surface = useSurface();
  // Beside the list (ADR 0212) its conversation opens in the split's pane.
  const opener = useChatOpener();
  if (row.kind !== "dm") return null;
  const invite = t("mobile.chat.messageTo", { name: row.with.name });
  // Its own last words, unread: shown in place of the invitation (a reply from you keeps the invitation).
  const theirs =
    row.unread > 0 && row.last && row.last.author?.type === row.with.type && row.last.author.id === row.with.id
      ? previewBody(t, row.last.text, row.last.meta ?? null, row.last.mediaKind)
      : "";
  const words = theirs ? `${row.with.name}: ${theirs}` : invite;
  const open = () => {
    if (!row.channelId) onStart(row.with.id);
    else if (opener) opener.open({ channelId: row.channelId, threadId: null });
    else router.push(chatHref(row.channelId));
  };
  return (
    <PressScale
      to={0.985}
      haptic={false}
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={words}
      accessibilityHint={theirs ? invite : undefined}
      style={[styles.field, surface]}
      contentStyle={styles.inside}
    >
      <AgentFace agentId={row.with.id} size={FACE} radius={FACE / 2} mode={faceMode} />
      <Text variant="body" tone={theirs ? "ink" : "muted"} numberOfLines={1} style={styles.grow}>
        {words}
      </Text>
    </PressScale>
  );
}

/** The field's height and its face (framed in its sky): it sits as far from the left edge as from the top and bottom. */
const HEIGHT = 54;
const FACE = 38;

const styles = StyleSheet.create({
  field: { minHeight: HEIGHT, borderRadius: HEIGHT / 2 },
  inside: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
    paddingLeft: (HEIGHT - FACE) / 2,
    paddingRight: SPACE[4],
    paddingVertical: SPACE[2],
  },
  grow: { flex: 1, minWidth: 0 },
});
