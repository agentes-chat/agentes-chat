import {
  type DraftQuoteSlice,
  draftComment,
  joinDraftQuotes,
  removeDraftQuote,
  withDraftComment,
} from "@agenteschat/client/lib/quotes";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import { Button } from "@/ui/Button";
import { COMPOSER_FILE_RADIUS } from "@/ui/Composer";
import { GroupedList, GroupedTextField } from "@/ui/Grouped";
import { RADIUS } from "@/ui/radius";
import { SPACE } from "@/ui/rhythm";
import { Sheet } from "@/ui/Sheet";
import { SheetBar } from "@/ui/SheetBar";
import { PassageCard, type QuotedMessage } from "./OriginalCard";

/**
 * What the message being written quotes, over its words in the field: each passage as the card it is once sent, with
 * what is said under it (the last one's is in the field). A tap opens the whole passage.
 */
export function ComposerQuotes({
  slices,
  onChange,
  onSource,
}: {
  slices: readonly DraftQuoteSlice[];
  onChange: (nextDraft: string) => void;
  onSource?: ((from: QuotedMessage) => void) | undefined;
}) {
  const { t } = useTranslation();
  const [selection, setEdit] = useState<{ index: number; draft: string; text: string } | null>(null);
  const draft = joinDraftQuotes(slices);
  if (selection && selection.draft !== draft) setEdit(null);
  const active = selection ? slices[selection.index] : undefined;
  const quote = active?.kind === "quote" ? active.quote : undefined;
  const source = quote?.source?.kind === "message" && !quote.source.deleted ? quote.source : undefined;
  const quoteTitle = t("channel.draftQuote.title");
  const draftTitle = t("channel.draftQuote.opening");
  const close = () => setEdit(null);
  const change = (next: readonly DraftQuoteSlice[]) => {
    close();
    onChange(joinDraftQuotes(next));
  };
  const shown = slices.flatMap((slice, index) =>
    slice.kind === "quote" || (index === 0 && slice.text.trim()) ? [{ slice, index }] : [],
  );
  const alone = shown.length === 1;
  const strip = useRef<ScrollViewInstance>(null);
  const held = useRef(shown.length);
  let number = 0;
  const occurrences = new Map<string, number>();
  const cards = shown.map(({ slice, index }) => {
    const occurrence = (occurrences.get(slice.text) ?? 0) + 1;
    occurrences.set(slice.text, occurrence);
    const of = slice.kind === "quote" ? slice.quote : undefined;
    return (
      <PassageCard
        key={of ? `${occurrence}:${slice.text}` : "opening"}
        source={of?.source ?? null}
        text={of?.text ?? slice.text.trim()}
        lines={2}
        note={of && index + 2 < slices.length ? draftComment(slices, index).trim().replace(/\s+/g, " ") : ""}
        label={of ? `${quoteTitle} ${++number}` : draftTitle}
        onPress={() => setEdit({ index, draft, text: draftComment(slices, index) })}
        style={[styles.card, alone ? null : styles.oneOfMany]}
      />
    );
  });

  return (
    <>
      {alone ? (
        cards
      ) : (
        <ScrollView
          ref={strip}
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          onContentSizeChange={() => {
            if (shown.length > held.current) strip.current?.scrollToEnd({ animated: false });
            held.current = shown.length;
          }}
          style={styles.strip}
          contentContainerStyle={styles.row}
        >
          {cards}
        </ScrollView>
      )}
      <Sheet
        open={!!selection}
        onClose={close}
        detents={[1]}
        header={<SheetBar title={quote ? quoteTitle : draftTitle} onClose={close} />}
      >
        {selection ? (
          <View style={styles.details}>
            {quote ? <PassageCard source={quote.source} text={quote.text} style={styles.whole} /> : null}
            <GroupedList>
              <GroupedTextField
                multiline
                label={quote ? t("channel.draftQuote.comment") : draftTitle}
                value={selection.text}
                onChangeText={(text) => setEdit({ ...selection, text })}
                style={styles.comment}
              />
            </GroupedList>
            <Button
              variant="primary"
              label={t("common.save")}
              disabled={selection.text === draftComment(slices, selection.index)}
              onPress={() => change(withDraftComment(slices, selection.index, selection.text))}
              wide
              wrap
            />
            {source && onSource ? (
              <Button
                variant="secondary"
                label={t("channel.draftQuote.source")}
                onPress={() => {
                  close();
                  onSource({ messageId: source.messageId, threadId: source.threadId ?? null });
                }}
                wide
                wrap
              />
            ) : null}
            {quote ? (
              <Button
                variant="ghost"
                danger
                label={t("channel.draftQuote.remove")}
                onPress={() => change(removeDraftQuote(slices, selection.index))}
                wide
                wrap
              />
            ) : null}
          </View>
        ) : null}
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  strip: { flexGrow: 0 },
  row: { gap: SPACE[2] },
  card: { borderRadius: COMPOSER_FILE_RADIUS },
  oneOfMany: { width: 272 },
  details: { gap: SPACE[3] },
  whole: { borderRadius: RADIUS.xl },
  comment: { maxHeight: 200 },
});
