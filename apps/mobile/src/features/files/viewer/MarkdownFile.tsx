import type { ArtifactDetail } from "@agenteschat/client";
import { useMemo } from "react";
import { View } from "react-native";
import { PAGE_X } from "@/ui";
import { PaperList } from "../../shared/PaperList";
import { type DocBlock, docBlocks } from "../../wiki/logic";
import { BLOCK_GAP, WikiBlock } from "../../wiki/WikiDoc";
import { TextComing, useFileText } from "./file-text";
import { useFilePage } from "./useFilePage";

const NONE: DocBlock[] = [];

/** A Markdown file as it reads, set as a page of the wiki is. */
export function MarkdownFile({ detail }: { detail: ArtifactDetail }) {
  const text = useFileText(detail);
  const [page] = useFilePage(detail, { text: text.data });
  const blocks = useMemo(() => (text.data === undefined ? NONE : docBlocks(text.data)), [text.data]);
  return (
    <PaperList
      {...page}
      side={PAGE_X}
      data={blocks}
      keyExtractor={(_, i) => String(i)}
      initialNumToRender={12}
      renderItem={({ item, index }) => (
        <View style={index > 0 ? { marginTop: BLOCK_GAP } : null}>
          <WikiBlock block={item} />
        </View>
      )}
      ListEmptyComponent={<TextComing text={text} />}
    />
  );
}
