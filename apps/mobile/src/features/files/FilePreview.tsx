import { type Artifact, type ArtifactDetail, type ArtifactLiveContent, useArtifact } from "@agenteschat/client";
import { Image } from "expo-image";
import { memo, type ReactNode, useMemo, useState } from "react";
import { Platform, Text as RNText, StyleSheet, View } from "react-native";
import { systemText, useTheme, weights } from "@/ui";
import { cropLine } from "@/ui/crop";
import { SPACE } from "@/ui/rhythm";
import { Printed } from "@/ui/theme";
import { type CardPreview, cardPreview, cardShape } from "../drive/logic";
import { LiveCover } from "../live-files/shared/LiveCover";
import { useOrgId } from "../shared/hooks";
import { MONO } from "../shared/parts";
import { makesSmall, pdfPreviewable } from "./logic";
import { PdfCover, useInSight } from "./pdf-preview";
import { pictureKey, useRemoteFile, useTilePicture } from "./source";
import { VideoStill } from "./VideoPlayer";

const CROP = cropLine();

/**
 * A file as it is inside, filling its box: a document's first lines under its title, a table's first rows, a diff's
 * first changed lines, the picture itself, a PDF's first page, a live file's grid, first slide or canvas map, and only
 * for what can't be drawn its type's letters. At its exact version, shared with the viewer. `points`: how wide a
 * picture is shown, for the server's small copy of it.
 */
export function FilePreview({ artifact: a, points }: { artifact: Artifact; points: number }) {
  const orgId = useOrgId();
  const image = cardShape(a) === "image";
  // At its exact version: never stale, and shared with the viewer.
  const detail = useArtifact(orgId, image ? null : a.id, a.version);
  if (image) return <ImagePreview artifact={a} points={points} />;
  const content = detail.data?.content;
  if (!content) return <Placeholder />;
  const p = cardPreview(a.title, content);
  if (p.kind === "image") return <ImagePreview artifact={a} detail={detail.data} points={points} />;
  if (p.kind === "live") return <LivePreview content={p.content} />;
  if (p.kind === "video") return <VideoPreview artifact={a} ext={p.ext} />;
  // A PDF shows its first page over its type's tile, downloaded only once its card is in sight: the grid draws every
  // card at once.
  if (p.kind === "file" && detail.data && pdfPreviewable(detail.data))
    return (
      <PdfCover detail={detail.data} waitForSight>
        <ContentPreview preview={p} />
      </PdfCover>
    );
  return <ContentPreview preview={p} />;
}

/** The page is drawn this much larger than it is shown and then made small, so its words keep a card's sizes. */
const DRAWN = 2;
/** A page's soft shadow on glass; on Android nothing casts one that doesn't float. */
const SHADOW = "0 4px 12px rgba(13, 20, 40, 0.12)";

/**
 * A file as its own small page, before its name (ADR 0337): never an icon of its type. White paper in both themes, a
 * shade lower in dark. What it shows is the file's, so a screen reader hears only the name beside it.
 */
export const FilePage = memo(function FilePage({ artifact, width, height }: FilePageProps) {
  const { colors, scheme } = useTheme();
  const dark = scheme === "dark";
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.page,
        { width, height, borderColor: colors.separator, boxShadow: dark || Platform.OS === "android" ? "" : SHADOW },
      ]}
    >
      <Printed>
        <View style={[styles.drawn, { width: width * DRAWN, height: height * DRAWN }]}>
          <FilePreview artifact={artifact} points={width} />
        </View>
      </Printed>
      {dark ? <View style={styles.dim} /> : null}
    </View>
  );
});

export interface FilePageProps {
  artifact: Artifact;
  width: number;
  height: number;
}

/** A live file's preview at the card's size (its slide and its canvas map fit the box). */
function LivePreview({ content }: { content: ArtifactLiveContent }) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  return (
    <View
      style={StyleSheet.absoluteFill}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        // The same box keeps its object: a layout pass that changed nothing doesn't draw the cover again.
        setBox((was) => (was.width === width && was.height === height ? was : { width, height }));
      }}
    >
      {box.width > 0 ? <LiveCover content={content} width={box.width} height={box.height} /> : null}
    </View>
  );
}

/**
 * A video's card: its still (`VideoStill`: a moment in, with its length, read once per version and shared with the
 * message's tile and the viewer) over its type's tile, which stays while the still is read and when this phone can't
 * open the video. Its link is read only once the card comes in sight: the grid draws every card at once.
 */
function VideoPreview({ artifact: a, ext }: { artifact: Artifact; ext: string }) {
  const sight = useInSight(true);
  const link = useRemoteFile(useOrgId(), sight.seen ? a.id : null, a.version);
  const source = useMemo(() => (link.data ? { uri: link.data.uri, headers: link.data.headers } : null), [link.data]);
  return (
    <View
      ref={sight.ref}
      onLayout={sight.seen ? undefined : sight.look}
      style={StyleSheet.absoluteFill}
      accessible={false}
      aria-hidden
    >
      <ContentPreview preview={{ kind: "file", ext }} />
      <VideoStill source={source} stillKey={pictureKey(a.id, a.version)} />
    </View>
  );
}

/**
 * A picture's card: the server's small copy (`useTilePicture`), wide enough for where it is shown (`points`), which the
 * viewer opens on while the whole picture loads. Its type says whether the server makes one when its details are here
 * (a name that doesn't say), else its name.
 */
function ImagePreview({
  artifact: a,
  detail,
  points,
}: {
  artifact: Artifact;
  detail?: ArtifactDetail | undefined;
  points: number;
}) {
  const { colors: c } = useTheme();
  const picture = useTilePicture(useOrgId(), a.id, a.version, { points, small: makesSmall(detail, a.title) });
  if (!picture.source) return <View style={[StyleSheet.absoluteFill, { backgroundColor: c.sunken }]} />;
  return (
    <Image
      source={picture.source}
      recyclingKey={picture.key}
      onLoad={picture.drawn}
      onError={picture.onError}
      // Kept decoded in memory too: a card scrolled back or a grid drawn again shows it without decoding it anew.
      cachePolicy="memory-disk"
      contentFit="cover"
      transition={160}
      style={StyleSheet.absoluteFill}
      accessible={false}
    />
  );
}

/** Before the content arrives: neutral lines. */
function Placeholder() {
  const { colors: c } = useTheme();
  return (
    <View style={styles.pad}>
      {[90, 75, 82].map((w) => (
        <View key={w} style={[styles.line, { width: `${w}%`, backgroundColor: c.sunken }]} />
      ))}
    </View>
  );
}

/** Crop a text preview inside its padding. */
function Above({ children }: { children: ReactNode }) {
  return (
    <View style={[styles.above, styles.abovePad]}>
      <View style={[styles.clip, styles.lines]}>{children}</View>
    </View>
  );
}

function ContentPreview({
  preview: p,
}: {
  preview: Exclude<CardPreview, { kind: "image" } | { kind: "live" } | { kind: "video" }>;
}) {
  const { colors: c, fonts } = useTheme();
  switch (p.kind) {
    case "document":
      return (
        <Above>
          <RNText
            numberOfLines={2}
            maxFontSizeMultiplier={1}
            style={[styles.docHead, { fontFamily: fonts.display, color: c.ink }]}
          >
            {p.head}
          </RNText>
          {p.lines.map((l, i) => (
            <RNText
              // biome-ignore lint/suspicious/noArrayIndexKey: a static preview
              key={i}
              numberOfLines={1}
              maxFontSizeMultiplier={1}
              // A crop of the page, cut at the card's edge: an "…" read as words cut short.
              style={[styles.docLine, { color: c.muted }, CROP]}
            >
              {l}
            </RNText>
          ))}
        </Above>
      );
    case "table": {
      const cols = Math.max(1, p.columns.length);
      const cell = (text: string, head: boolean, key: string) => (
        <View
          key={key}
          style={[
            styles.cell,
            { width: `${100 / cols}%`, borderColor: c.line2 },
            head && { backgroundColor: c.sunken },
          ]}
        >
          <View style={styles.cellClip}>
            <RNText
              numberOfLines={1}
              maxFontSizeMultiplier={1}
              style={[styles.cellText, { color: head ? c.ink2 : c.muted }, head && styles.bold, CROP]}
            >
              {text}
            </RNText>
          </View>
        </View>
      );
      return (
        <View style={[styles.above, styles.table]}>
          {p.columns.map((h, j) => cell(h, true, `h${j}`))}
          {p.rows.flatMap((r, i) => r.map((v, j) => cell(v, false, `${i}:${j}`)))}
        </View>
      );
    }
    case "diff":
      return (
        <Above>
          {p.lines.map((l, i) => (
            <RNText
              // biome-ignore lint/suspicious/noArrayIndexKey: a static preview
              key={i}
              numberOfLines={1}
              maxFontSizeMultiplier={1}
              style={[
                styles.code,
                { fontFamily: MONO, color: l.kind === "add" ? c.ok : l.kind === "del" ? c.danger : c.faint },
                CROP,
              ]}
            >
              {l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}
              {l.text}
            </RNText>
          ))}
        </Above>
      );
    case "file":
      return (
        <View style={styles.fileWrap}>
          <View style={[styles.fileTile, { backgroundColor: c.sunken }]}>
            <RNText maxFontSizeMultiplier={1} style={[styles.fileExt, { color: c.muted }]}>
              {p.ext}
            </RNText>
          </View>
        </View>
      );
  }
}

const styles = StyleSheet.create({
  // The corner of what someone made: tight at its foot, as a bubble's and a request's paper.
  page: {
    borderRadius: 10,
    borderBottomLeftRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: "#ffffff",
    overflow: "hidden",
  },
  drawn: { transformOrigin: "left top", transform: [{ scale: 1 / DRAWN }] },
  // White as an ink on a dark screen glares: the page stands a shade lower there.
  dim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0, 0, 0, 0.08)" },
  pad: { padding: SPACE[3], gap: SPACE[2] },
  above: { flex: 1, overflow: "hidden" },
  abovePad: { padding: SPACE[3] },
  clip: { flex: 1, overflow: "hidden" },
  // A cell's words cropped inside its padding, not at its line.
  cellClip: { overflow: "hidden" },
  lines: { gap: SPACE[1] },
  line: { height: 5, borderRadius: 2 },
  // The built-in display font is its Light face already; Android finds a built-in font by its file name, and a weight
  // would make it look for (or fake) another face.
  docHead: {
    fontSize: 15,
    lineHeight: 17,
    marginBottom: SPACE[1],
    ...(Platform.OS === "android" ? {} : { fontWeight: "300" }),
  },
  docLine: { fontSize: 10, lineHeight: 13 },
  table: { flexDirection: "row", flexWrap: "wrap" },
  cell: {
    overflow: "hidden",
    borderRightWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: SPACE[2],
    paddingVertical: SPACE[1],
  },
  cellText: { fontSize: 9 },
  bold: { fontWeight: "700" },
  code: { fontSize: 9.5, lineHeight: 14 },
  fileWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingBottom: SPACE[4] },
  fileTile: { width: 52, height: 62, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  fileExt: { ...systemText("caption", weights.bold) },
});
