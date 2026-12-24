import { type CodingTask, codingAppLabel, codingRefsOf, codingStateKeys, useCodingSession } from "@agenteschat/client";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { Text as RNText, StyleSheet, View } from "react-native";
import { type ChipLine, Icon, InlineChip, ProviderLogo } from "@/ui";
import { router } from "@/ui/navigation";
import { refLook } from "../../chat/logic";
import { useChipLine } from "../../chat/look";
import { useRowOrgId } from "../../chat/row-data";
import { useRowEnv } from "../../chat/row-env";
import { useColors } from "../../shared/hooks";
import { codingSessionHref } from "../logic";

interface MentionedSessions {
  refs: Record<string, string>;
  readOnly: boolean;
}
const Mentioned = createContext<MentionedSessions | null>(null);

/** The coding sessions a message names, for the `@handle`s in its words (`meta.codingRefs`). */
export function MentionedSessions({
  meta,
  readOnly,
  children,
}: {
  meta: Record<string, unknown> | null | undefined;
  readOnly: boolean;
  children: ReactNode;
}) {
  const refs = codingRefsOf(meta);
  const value = useMemo(() => (refs ? { refs, readOnly } : null), [refs, readOnly]);
  return value ? <Mentioned.Provider value={value}>{children}</Mentioned.Provider> : children;
}

/** The session `handle` meant when the message was written, null when it names someone. */
export function useMentionedSession(handle: string) {
  const mentioned = useContext(Mentioned);
  const id = mentioned?.refs[handle.toLowerCase()];
  return mentioned && id ? { id, readOnly: mentioned.readOnly } : null;
}

/** `@session` in a message (the web's `CodingRef`): its title and how it stands, live. A tap opens all of it. `ink`:
 * over a solid bubble of mine. */
export function SessionMention({
  id,
  readOnly,
  text,
  line,
  ink,
}: {
  id: string;
  readOnly: boolean;
  text: string;
  line?: ChipLine | undefined;
  ink?: string | undefined;
}) {
  const { t } = useRowEnv();
  const c = useColors();
  const chip = useChipLine(line);
  const { data, live } = useCodingSession(useRowOrgId(), id);
  if (!data) return <RNText>{text}</RNText>;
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
