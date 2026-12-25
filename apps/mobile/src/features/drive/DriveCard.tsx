import type { Artifact, LivePresent } from "@agenteschat/client";
import { whoSees } from "@agenteschat/client/lib/drive";
import { formatPercent } from "@agenteschat/client/lib/format";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { IconButton, PressScale, SCREEN_X, Text, useFontScale, useInfoHint, useTheme } from "@/ui";
import { useContentWidth } from "@/ui/pane";
import { readableSide } from "@/ui/readable";
import { useRowDirectory } from "../chat/row-data";
import { FilePreview } from "../files/FilePreview";
import type { FileRef } from "../files/logic";
import { useOpenFile } from "../files/open";
import { PresentFaces, useInItNow } from "../live-files/shared/HereFaces";
import { Face } from "../shared/Face";
import { useMeId, useWhen } from "../shared/hooks";
import { useSurface } from "../shared/parts";
import { driveColumns, GRID_GAP, kindKey } from "./logic";
import type { Uploading } from "./useDriveUpload";

// Android already outlines the preview. Drawing a second edge with two rounded shadows
// on every tile stalls the first frame of the grid, including while a file uploads.
function usePreviewSurface() {
  const surface = useSurface();
  return Platform.OS === "android" ? { backgroundColor: surface.backgroundColor } : surface;
}

export function useDriveGrid() {
  const screen = useContentWidth();
  const width = screen - 2 * (readableSide(screen) + SCREEN_X);
  const columns = driveColumns(width, useFontScale());
  return { columns, points: columns === 1 ? width : (width - GRID_GAP) / 2 };
}

/** A Drive item as it's opened: at its version, its kind and name saying what it is before its details load. */
export const driveRef = (a: Pick<Artifact, "id" | "kind" | "title" | "version">): FileRef => ({
  id: a.id,
  version: a.version,
  title: a.title,
  kind: a.kind,
});

/**
 * A Drive card: the real preview at the item's version (a document's first lines under its title, a table's first
 * rows, a diff's first changed lines, the picture itself, a PDF's first page, a file's type tile, a live file's grid,
 * first slide or canvas map), then the name, who made it, when, and the faces of who is in a live file now (`present`,
 * asked for the whole grid at once); a private one, a lock beside who made it whose tap says who sees it (also in the
 * card's accessibility label), as the web card's. The kind is only in that label: the preview shows it. A tap opens it
 * as every file opens (`openFile`): a picture or a video in the picture viewer, among the grid's (`siblings`, in the
 * grid's order), a live file on its own screen.
 */
export const DriveCard = memo(function DriveCard({
  artifact: a,
  wide,
  highlighted = false,
  siblings,
  onMenu,
  present,
}: {
  artifact: Artifact;
  wide: boolean;
  highlighted?: boolean;
  siblings?: readonly FileRef[];
  /** Its menu, from its ⋯ and a long press; `open` opens it as a tap does. */
  onMenu?: (a: Artifact, open: () => void) => void;
  present?: readonly LivePresent[];
}) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const surface = usePreviewSurface();
  const { points } = useDriveGrid();
  const dir = useRowDirectory();
  const when = useWhen();
  const kind = kindKey(a);
  const author = dir.nameOf(a.createdBy);
  const who = whoSees(t, a, dir.nameOf, useMeId() ?? "");
  const lock = useInfoHint({ name: who ?? "", text: who ?? "", icon: "lock", size: 12, variant: "footnote" });
  const open = useOpenFile();
  const inItNow = useInItNow(present);
  const menu = onMenu && (() => onMenu(a, () => void open(driveRef(a), siblings)));
  return (
    // Opening it is navigation, as every file's: the card gives under the finger, no tap.
    <PressScale
      to={0.97}
      haptic={false}
      fill={false}
      onPress={() => void open(driveRef(a), siblings)}
      {...(menu ? { onLongPress: menu } : {})}
      accessibilityRole="button"
      accessibilityLabel={[a.title, t(`mobile.drive.kind.${kind}`), author, who, when.short(a.updatedAt), inItNow]
        .filter(Boolean)
        .join(", ")}
      style={styles.card}
    >
      <View
        style={[
          styles.preview,
          wide && styles.wide,
          surface,
          { borderColor: c.line2 },
          highlighted && { borderWidth: 2, borderColor: c.ink },
        ]}
      >
        <View style={styles.crop}>
          <FilePreview artifact={a} points={points} />
        </View>
      </View>
      <View style={styles.titled}>
        <Text variant="subhead" numberOfLines={wide ? 3 : 2} style={styles.name}>
          {a.title}
        </Text>
        {menu ? <IconButton icon="more" small label={t("drive.folderMore", { name: a.title })} onPress={menu} /> : null}
      </View>
      <View style={styles.by}>
        <Face who={a.createdBy} size={16} live={false} />
        <Text variant="footnote" tone="faint" numberOfLines={wide ? 2 : 1} style={styles.grow}>
          {author ? t("mobile.drive.by", { name: author, when: when.short(a.updatedAt) }) : when.short(a.updatedAt)}
        </Text>
        {who ? lock.button : null}
        <PresentFaces present={present} ring={c.bg} said />
      </View>
      {who ? lock.text : null}
    </PressScale>
  );
});

/**
 * A file on its way into the Drive, in a card's shape until it's there: a spinner where its preview goes, its name and
 * "Sending the file…", a large one's percentage once it moves, and the × that stops it.
 */
export function UploadingCard({ file, onCancel }: { file: Uploading; onCancel: () => void }) {
  const { name, percent } = file;
  const wide = useDriveGrid().columns === 1;
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  const surface = usePreviewSurface();
  return (
    <View style={styles.card}>
      <View style={[styles.preview, wide && styles.wide, styles.waiting, surface, { borderColor: c.line2 }]}>
        <ActivityIndicator color={c.faint} />
      </View>
      <Text variant="subhead" numberOfLines={wide ? 3 : 1} style={styles.name}>
        {name}
      </Text>
      <View style={styles.sending}>
        <Text
          variant="footnote"
          tone="faint"
          numberOfLines={wide ? 2 : 1}
          style={styles.grow}
          accessibilityLabel={t("mobile.chat.attach.sending", { name })}
        >
          {percent === null ? t("mobile.chat.uploading") : formatPercent(i18n.language, percent)}
        </Text>
        <IconButton small icon="x" label={t("drive.cancelUpload", { name })} onPress={onCancel} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flex: 1, minWidth: 0 },
  wide: { aspectRatio: 2 },
  preview: {
    aspectRatio: 4 / 3,
    borderRadius: 14,
    borderWidth: Platform.OS === "android" ? 1 : StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  crop: { flex: 1, overflow: "hidden" },
  titled: { flexDirection: "row", alignItems: "flex-start", gap: 4 },
  name: { flex: 1, fontWeight: "600", marginTop: 8 },
  by: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  grow: { flex: 1, minWidth: 0 },
  waiting: { alignItems: "center", justifyContent: "center" },
  sending: { flexDirection: "row", alignItems: "center", gap: 8 },
});
