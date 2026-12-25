import { type CallMissedLine, type Message, useCloseAgentCall } from "@agenteschat/client";
import { agentCallOf, agentMissedText, missedCallWords } from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, CHROME_MAX_SCALE, EventPill, EventPillAction, Text, useToast, weights } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { useMeId, useOrgId, useWhen } from "../shared/hooks";
import { useCallEntry, useStartCall } from "./entry";

/** The way to call from a missed call's line, where the conversation offers one. */
function useCallBack(channelId: string, canWrite: boolean, agentId?: string) {
  const offered = useCallEntry({ channelId, thread: false, dm: true, voice: false, agentId }) !== null;
  const { start, pending } = useStartCall();
  return offered && canWrite ? { loading: pending, onPress: () => void start(channelId) } : null;
}

/**
 * A call nobody picked up (the web's `MissedCall`): "Missed call" for who missed it, "No answer" for who called, each
 * with the way to call.
 */
export function MissedCall({ message, line, canWrite }: { message: Message; line: CallMissedLine; canWrite: boolean }) {
  const { t } = useTranslation();
  const when = useWhen();
  const callBack = useCallBack(message.channelId, canWrite);
  const words = missedCallWords(line, useMeId());
  return (
    <EventPill
      mark="call"
      time={when.time(message.createdAt)}
      actions={callBack && <EventPillAction label={t(words.call)} {...callBack} />}
    >
      {t(words.said)}
    </EventPill>
  );
}

type Left = Pick<Message, "id" | "channelId" | "meta">;

/** "Don't call me for this" on what an agent's call left here, for whom it called, then its Undo. Null on the rest. */
function useDontCall(message: Left) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const close = useCloseAgentCall(useOrgId());
  const call = agentCallOf(message.meta, useMeId());
  const said = call?.closed === true;
  // No cache update reaches a page of older messages: what was pressed stands until the message says otherwise.
  const [pressed, setPressed] = useState<boolean | null>(null);
  const [was, setWas] = useState(said);
  if (was !== said) {
    setWas(said);
    setPressed(null);
  }
  if (!call) return null;
  const closed = pressed ?? said;
  return {
    closed,
    label: t(closed ? "call.dontCall.undo" : "call.dontCall.ask"),
    disabled: close.isPending,
    onPress: () => {
      setPressed(!closed);
      close.mutate(
        { channelId: message.channelId, messageId: message.id, call, closed: !closed },
        {
          onError: (error) => {
            setPressed(null);
            toast({ title: errorText(t, error, i18n.language), icon: "x" });
          },
        },
      );
    },
  };
}

/** What "Don't call me for this" says once pressed, before its Undo. */
function NoMoreCalls({ variant }: { variant: "label" | "subhead" }) {
  const { t } = useTranslation();
  return (
    <Text
      variant={variant}
      tone="muted"
      maxFontSizeMultiplier={CHROME_MAX_SCALE}
      accessibilityLiveRegion="polite"
      style={styles.done}
    >
      {t("call.dontCall.done")}
    </Text>
  );
}

/** The same button under the recap of a call they answered, quiet, in the middle of the card. */
export function DontCall({ message }: { message: Left }) {
  const dont = useDontCall(message);
  if (!dont) return null;
  const { closed, ...button } = dont;
  return (
    <View style={styles.under}>
      {closed ? <NoMoreCalls variant="subhead" /> : null}
      <Button variant="text" size="card" muted={!closed} {...button} />
    </View>
  );
}

/**
 * Over an agent's message, when it is what it called to say (the web's `AgentMissedCall`): how its call ended and why it
 * called, with the way to call back and to have no more calls for it. Whoever else reads the conversation, and where it
 * is `readOnly`, sees the line alone.
 */
export function AgentMissedCall({
  message,
  line,
  canWrite,
  readOnly,
}: {
  message: Message;
  line: CallMissedLine;
  canWrite: boolean;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const when = useWhen();
  const mine = line.to?.id === useMeId() && !readOnly;
  const callBack = useCallBack(message.channelId, canWrite, line.from.id);
  const dont = useDontCall(message);
  return (
    <EventPill
      mark="call"
      time={when.time(message.createdAt)}
      actions={
        mine && (
          <>
            {callBack && <EventPillAction label={t("call.missed.callBack")} {...callBack} />}
            {dont && (
              // One action to the line: what it says and its Undo wrap together.
              <View style={styles.beside}>
                {dont.closed ? <NoMoreCalls variant="label" /> : null}
                <EventPillAction label={dont.label} disabled={dont.disabled} onPress={dont.onPress} />
              </View>
            )}
          </>
        )
      }
    >
      {agentMissedText(t, line)}
    </EventPill>
  );
}

const styles = StyleSheet.create({
  under: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    columnGap: SPACE[3],
  },
  beside: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", flexShrink: 1, columnGap: SPACE[4] },
  done: { alignSelf: "center", fontWeight: weights.regular },
});
