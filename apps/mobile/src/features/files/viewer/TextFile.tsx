import type { ArtifactDetail } from "@agenteschat/client";
import { highlightCode } from "@agenteschat/client/lib/code";
import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { type HeaderMenuItem, PAGE_X, Text } from "@/ui";
import { CodeText } from "../../chat/CodeCard";
import { PaperList } from "../../shared/PaperList";
import { documentText } from "../document-preview";
import { fileInfo, textChunks } from "../logic";
import { TextComing, useFileText } from "./file-text";
import { useFilePage } from "./useFilePage";

const NONE: string[] = [];

/**
 * A text, code or a diagram's source: only the pieces near the reader are drawn and coloured. A JSON file reads set
 * out line by line, and its menu has it as it was written.
 */
export function TextFile({ detail }: { detail: ArtifactDetail }) {
  const { t } = useTranslation();
  const { name, mime } = useMemo(() => fileInfo(detail), [detail]);
  const text = useFileText(detail);
  const source = text.data;
  const { formatted, language } = useMemo(() => documentText(name, mime, source ?? ""), [name, mime, source]);
  const [raw, setRaw] = useState(false);
  const shown = raw ? source : (formatted ?? source);
  const pieces = useMemo(() => (shown === undefined ? NONE : textChunks(shown)), [shown]);
  const asWritten: HeaderMenuItem = {
    icon: "code",
    sf: "chevron.left.forwardslash.chevron.right",
    label: t("mobile.code.raw"),
    checked: raw,
    section: "look",
    onPress: () => setRaw((on) => !on),
  };
  const [page] = useFilePage(detail, { text: source, menu: formatted === null ? [] : [asWritten] });
  return (
    <PaperList
      {...page}
      side={PAGE_X}
      data={pieces}
      keyExtractor={(_, i) => String(i)}
      initialNumToRender={1}
      maxToRenderPerBatch={2}
      windowSize={5}
      renderItem={({ item }) => <Piece text={item} language={language} />}
      ListEmptyComponent={<TextComing text={text} />}
    />
  );
}

const Piece = memo(function Piece({ text, language }: { text: string; language: string }) {
  if (language) return <CodeText lines={highlightCode(text, language)} wrap />;
  return (
    <Text selectable tone="ink2">
      {text}
    </Text>
  );
});
