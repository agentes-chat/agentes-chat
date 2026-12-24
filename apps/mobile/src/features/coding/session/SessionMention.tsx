import {
  type CodingMention,
  type CodingTask,
  codingAppLabel,
  codingMentionsOf,
  codingStateKeys,
  useCodingSession,
} from "@agenteschat/client";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { type ChipLine, Icon, InlineChip, ProviderLogo } from "@/ui";
import { router } from "@/ui/navigation";
import { refLook } from "../../chat/logic";
import { useChipLine } from "../../chat/look";
import { useRowOrgId } from "../../chat/row-data";
import { useRowEnv } from "../../chat/row-env";
import { useColors } from "../../shared/hooks";
import { codingSessionHref } from "../logic";

interface MentionedSessions {
  sessions: Map<string, CodingMention>;
  readOnly: boolean;
}
const Mentioned = createContext<MentionedSessions | null>(null);

/** The coding sessions a message names, for the `@handle`s in its words. */
export function MentionedSessions({
  meta,
  readOnly,
  children,
}: {
  meta: Record<string, unknown> | null | undefined;
  readOnly: boolean;
  children: ReactNode;
}) {
  const value = useMemo(() => {
    const sessions = codingMentionsOf(meta);
    return sessions && { sessions, readOnly };
  }, [meta, readOnly]);
  return value ? <Mentioned.Provider value={value}>{children}</Mentioned.Provider> : children;
}

/** The session `handle` meant when the message was written, null when it names someone. */
export function useMentionedSession(handle: string) {
  const mentioned = useContext(Mentioned);
  const mention = mentioned?.sessions.get(handle.toLowerCase());
  return mentioned && mention ? { mention, readOnly: mentioned.readOnly } : null;
}

interface Drawn {
  line?: ChipLine | undefined;
  /** Over a solid bubble of mine. */
  ink?: string | undefined;
}

/** `@session` in a message (the web's `CodingRef`). Its title is there from the moment the message is sent, and how it
 * stands once read. */
export function SessionMention({
  mention: { id, title },
  readOnly,
  ...drawn
}: { mention: CodingMention; readOnly: boolean } & Drawn) {
  return id ? (
    <LiveMention id={id} title={title} readOnly={readOnly} {...drawn} />
  ) : (
    <NamedMention title={title} {...drawn} />
  );
}

/** The session by its name alone. Only T3 Code's sessions are mentioned. */
function NamedMention({ title, line, ink }: { title: string } & Drawn) {
  const chip = useChipLine(line);
  const look = refLook(useColors(), ink);
  return (
    <InlineChip
      line={chip}
      color={look.color}
      plate={look.backgroundColor}
      lead={<ProviderLogo id="t3" size="xs" />}
      words={title}
    />
  );
}

/** How the session stands, live. A tap opens all of it. */
function LiveMention({ id, title, readOnly, line, ink }: { id: string; title: string; readOnly: boolean } & Drawn) {
  const { t } = useRowEnv();
  const c = useColors();
  const chip = useChipLine(line);
  const { data, live } = useCodingSession(useRowOrgId(), id);
  if (!data) return <NamedMention title={title} line={line} ink={ink} />;
  const look = refLook(c, ink);
  const state = data.prState === "merged" ? t("coding.session.merged") : t(codingStateKeys[data.state]);
  return (
    <InlineChip
      line={chip}
      color={look.color}
      plate={look.backgroundColor}
      lead={<ProviderLogo id={data.provider} size="xs" />}
      words={data.title}
      accessibilityLabel={[data.title, codingAppLabel(data.provider), state].join(", ")}
      onPress={() => router.push(codingSessionHref(id, { readOnly }))}
    >
      <Standing data={data} live={live} ink={look.color} />
    </InlineChip>
  );
}

/** At work, waiting on someone, or over: one small sign after the title. */
function Standing({ data, live, ink }: { data: CodingTask; live: boolean; ink: string }) {
  const c = useColors();
  if (data.state === "completed" && !live)
    return <Icon name={data.prState === "merged" ? "checks" : "check"} size={14} color={ink} />;
  const color = live ? c.info : data.state === "waiting" ? c.amber : data.state === "failed" ? c.danger : null;
  return color ? <View style={[styles.dot, { backgroundColor: color }]} /> : null;
}

const styles = StyleSheet.create({ dot: { width: 6, height: 6, borderRadius: 3 } });
