import type { ArtifactDetail } from "@agenteschat/client";
import { isolatedPage } from "@agenteschat/client/lib/isolated-page";
import { type ReactNode, useMemo, useReducer, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { DOCK, Dock, type DockShape, RADIUS, useTheme } from "@/ui";
import { BUTTON_SIZES } from "@/ui/Button";
import { footOver } from "@/ui/dock-shape";
import { PageFoot } from "@/ui/PageFoot";
import { SPACE } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { ISOLATED_WEB_VIEW, STORAGE_STANDINS } from "../../blocks/logic";
import { LoadFailed } from "../../shared/FirstUse";
import { PaperBar, usePaper } from "../../shared/PaperPage";
import { documentPage } from "../document-preview";
import { PageBones } from "../PageBones";
import { useFilePage } from "./useFilePage";

/** Its HTML, once it is here, or why it isn't. */
interface Html {
  html: string | undefined;
  failed: boolean;
  error?: unknown;
  onRetry: () => void;
}

/**
 * A file that is a page of its own (ADR 0339): it runs from under the bar, which says the file's name, to the screen's
 * sides, and scrolls by itself. With something at the foot (its conversation's `glass`, or `foot`, the page's one
 * action) it ends over that: it may hold a bar of its own at its end, which nothing of ours covers.
 */
export function WebFile({
  detail,
  glass = null,
  foot,
  ...page
}: Html & { detail: ArtifactDetail; glass?: DockShape | null; foot?: ReactNode }) {
  const { colors: c } = useTheme();
  const insets = useSafeAreaInsets();
  const { paper } = usePaper();
  const [{ title, actions }] = useFilePage(detail);
  const [button, setButton] = useState<number>(BUTTON_SIZES.md.height);
  const stands = foot ? button : glass ? DOCK.height : 0;
  return (
    <View style={[styles.fill, { backgroundColor: c.bg }]}>
      {foot ? (
        <PageFoot height={button} onHeight={setButton}>
          {foot}
        </PageFoot>
      ) : null}
      <View
        style={[
          styles.fill,
          { marginTop: paper.bar },
          stands > 0 && [styles.ends, { marginBottom: footOver(os, insets.bottom) + stands + SPACE[2] }],
        ]}
      >
        <IsolatedHtml key={`${detail.id}@${detail.shownVersion}`} {...page} />
        {stands > 0 ? <View pointerEvents="none" style={[styles.edge, { borderColor: c.line2 }]} /> : null}
        {/* Its end over Android's navigation bar, on its white (iOS insets the page's own scroll instead). */}
        {stands === 0 && Platform.OS === "android" && page.html !== undefined ? (
          <View style={[styles.white, { height: insets.bottom }]} />
        ) : null}
      </View>
      <PaperBar paper={paper} title={title} actions={actions} always joined />
      <Dock shape={glass} ground={null} />
    </View>
  );
}

/** Before a page's own head: the phone's width, and stand-ins for the storage a page here has none of. */
const PAGE_HEAD = `<meta name="viewport" content="width=device-width, initial-scale=1">${STORAGE_STANDINS}`;

/**
 * A page drawn as a page, apart from the app as everything an agent writes runs (ADR 0019: `ISOLATED_WEB_VIEW` with
 * `isolatedPage`'s policy: no network, cookies, storage or way off it), at the phone's width. On white, as a page is
 * when it sets no background of its own.
 */
function IsolatedHtml({ html, failed, error, onRetry }: Html) {
  const source = useMemo(() => (html !== undefined ? { html: isolatedPage(html, PAGE_HEAD) } : null), [html]);
  const [page, update] = useReducer(documentPage, "open");
  if (source === null) return failed ? <LoadFailed size="page" error={error} onRetry={onRetry} /> : <PageBones />;
  if (page === "failed") return <LoadFailed size="page" onRetry={() => update("retry")} />;
  return (
    <WebView
      key={page}
      source={source}
      {...ISOLATED_WEB_VIEW}
      startInLoadingState
      renderLoading={() => <PageBones cover />}
      onError={() => update("error")}
      onContentProcessDidTerminate={() => update("discarded")}
      onRenderProcessGone={(event) => update(event.nativeEvent.didCrash ? "error" : "discarded")}
      // iOS: the page scrolls under the home indicator and ends above it (a web view's own default is "never").
      contentInsetAdjustmentBehavior="automatic"
      style={[styles.fill, styles.white]}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  white: { backgroundColor: "#fff" },
  // A sheet lying on the page: round where it ends, with a line there, since white on white has no other edge.
  ends: {
    overflow: "hidden",
    borderCurve: "continuous",
    borderBottomLeftRadius: RADIUS.section,
    borderBottomRightRadius: RADIUS.section,
  },
  edge: {
    position: "absolute",
    top: 0,
    bottom: 0,
    // Along the screen's sides it would be one line more.
    left: -1,
    right: -1,
    borderWidth: StyleSheet.hairlineWidth,
    borderTopWidth: 0,
    borderCurve: "continuous",
    borderBottomLeftRadius: RADIUS.section,
    borderBottomRightRadius: RADIUS.section,
  },
});
