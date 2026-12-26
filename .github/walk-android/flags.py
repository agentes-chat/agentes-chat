"""Measuring only, on the test runner's own checkout: parts of the home and of a conversation left out by the link that
opens the app (`&off=sky.bar`), to weigh each one on the same phone. flags.py <root>"""
import os
import sys

M = sys.argv[1] + "/apps/mobile"


def rep(path, pairs):
    path = f"{M}/{path}"
    s = open(path).read()
    for old, new in pairs:
        assert s.count(old) == 1, (path, s.count(old), old[:90])
        s = s.replace(old, new)
    os.unlink(path)
    open(path, "w").write(s)


def off(*names):
    return " || ".join(f'(globalThis as any).__OFF?.("{n}")' for n in names)


rep("pictures/host.tsx", [
    ("const loadedAt = performance.now();\n", """const loadedAt = performance.now();
{
  const asked = /[?&]off=([^&#]*)/.exec(Linking.getLinkingURL() ?? "")?.[1] ?? "";
  const names = new Set(decodeURIComponent(asked).split(".").filter(Boolean));
  (globalThis as any).__OFF = (name: string) => names.has(name);
  console.log(`[pictures] off ${[...names].join(" ") || "nothing"}`);
}
"""),
])
rep("src/features/tabs/BottomBar.tsx", [
    ("""  const rides = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.get() }] }), [lift]);
  return (
    <View
      collapsable={false}""", f"""  const rides = useAnimatedStyle(() => ({{ transform: [{{ translateY: -lift.get() }}] }}), [lift]);
  if ({off("bar")}) return null;
  return (
    <View
      collapsable={{false}}"""),
])
rep("src/features/tabs/BarPlaces.tsx", [
    ("""  const beside = Math.max(0, (at.step - PLATE_W) / 2);""", f"""  if ({off("places")}) return null;
  const beside = Math.max(0, (at.step - PLATE_W) / 2);"""),
])
rep("src/features/tabs/BarField.tsx", [
    ("""  const hint = t("mobile.tabs.search");
  return (""", f"""  const hint = t("mobile.tabs.search");
  if ({off("field")}) return null;
  return ("""),
])
rep("src/ui/TabFoot.tsx", [
    ("""  const moved = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.get() }] }), [lift]);
  return (""", f"""  const moved = useAnimatedStyle(() => ({{ transform: [{{ translateY: -lift.get() }}] }}), [lift]);
  if ({off("ground")}) return null;
  return ("""),
    ("if (!focused || !events) return;", f"if (!focused || !events || {off('follow')}) return;"),
])
rep("src/ui/field-surface.ts", [
    ("  const edge = edges?.shadow.boxShadow", f"  if ({off('shadow')}) return {{ backgroundColor: colors.raised }} as never;\n  const edge = edges?.shadow.boxShadow"),
])
rep("src/features/chats/Greeting.tsx", [
    ("export const GreetingSky = memo(function GreetingSky() {\n", f"export const GreetingSky = memo(function GreetingSky() {{\n  if ({off('sky')}) return null;\n"),
    ("  if (!after) return null;", f"  if (!after || {off('ask')}) return null;"),
])
rep("src/agent/AgentAvatar.tsx", [
    ("  if (props.live === false) return", f"  if (props.live === false || {off('live')}) return"),
])
rep("src/agent/AuraFace.tsx", [
    ("  const picture = useAuraPicture(auras, box, box, on);\n  if (!on) return null;", f"  const picture = useAuraPicture(auras, box, box, on && !({off('aura')}));\n  if (!on || {off('aura')}) return null;"),
    ("  if (!on || !AuraView) return null;", f"  if (!on || !AuraView || {off('aura')}) return null;"),
])
# `native`: the agents drawn by Skia, as before Android's own views. Asked of the link itself: this file may load first.
rep("src/lib/app-perf.ts", [
    ('import type { ViewProps } from "react-native";\n', 'import * as FlagLinking from "expo-linking";\nimport type { ViewProps } from "react-native";\n'),
    ('const native = requireOptionalNativeModule<AppPerfNativeModule>("AppPerf");', """const whole = requireOptionalNativeModule<AppPerfNativeModule>("AppPerf");
const skia = /[?&]off=[^&#]*\\bnative\\b/.test(FlagLinking.getLinkingURL() ?? "");
const native: AppPerfNativeModule | null =
  whole && skia
    ? {
        hasAvatar: (key) => whole.hasAvatar(key),
        storeAvatar: (key, bytes, scale) => whole.storeAvatar(key, bytes, scale),
        preconnect: (url) => whole.preconnect(url),
      }
    : whole;
console.log(`[pictures] agents drawn by ${native?.drawFace ? "Android" : "Skia"}`);"""),
])
rep("src/features/chats/HomeWidgets.tsx", [
    ("  if (!home.error && !home.loading && widgets.length === 0 && !canAdd && !several) return null;", f"  if ({off('widgets')} || (!home.error && !home.loading && widgets.length === 0 && !canAdd && !several)) return null;"),
])
rep("src/features/chats/PinnedStrip.tsx", [
    ("  if (items.length === 0) return null;", f"  if (items.length === 0 || {off('pinned')}) return null;"),
])
rep("src/features/chats/HomeRow.tsx", [
    ("  if (keys.length === 0) return view;", f"  if (keys.length === 0 || {off('swipe')}) return view;"),
])
rep("src/features/chats/HomeSection.tsx", [
    ("  const layout = moves && !reduced ? LIST_MOVE : undefined;", f"  const layout = moves && !reduced && !({off('land')}) ? LIST_MOVE : undefined;"),
])
rep("src/features/work-along/WorkAlong.tsx", [
    ("  if (!along) return null;\n  const { lead, others } = along;", f"  if (!along || {off('along')}) return null;\n  const {{ lead, others }} = along;"),
])
rep("src/features/menu/MenuHost.tsx", [
    ("            {(drawn || live) && !wide ? (", f"            {{(drawn || live) && !wide && !({off('panel')}) ? ("),
    ("            style={[styles.fill, styles.clip, place, rounded]}", f"            style={{{off('clip')} ? styles.fill : [styles.fill, styles.clip, place, rounded]}}"),
])
rep("src/features/menu/WorkspaceTitle.tsx", [
    ("  if (!org) return null;", f"  if (!org || {off('title')}) return null;"),
])
rep("src/ui/SideScroll.tsx", [
    ("""      {pull ? <Pulled pull={pull}>{scroll}</Pulled> : scroll}
      <Animated.View pointerEvents="none" style={[styles.left, left]}>""", f"""      {{pull ? <Pulled pull={{pull}}>{{scroll}}</Pulled> : scroll}}
      {{{off('fades')} ? null : <>
      <Animated.View pointerEvents="none" style={{[styles.left, left]}}>"""),
    ("""          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
    </View>
  );""", """          style={StyleSheet.absoluteFill}
        />
      </Animated.View></>}
    </View>
  );"""),
])
rep("src/features/launch/tab-root.tsx", [
    ("  return useTabRootShown() ? children : null;", f"  const shown = useTabRootShown();\n  const focused = useIsFocused();\n  if ({off('tabs')} && !focused) return null;\n  return shown ? children : null;"),
])
rep("src/ui/cover.tsx", [
    ("  if (liquidGlass) return null;", f"  if (liquidGlass || {off('backdrop')}) return null;"),
])
rep("src/features/chat/ChatScreen.tsx", [
    ("      peeking ? null : OPAQUE_BAR ? (", f"      peeking || {off('wash')} ? null : OPAQUE_BAR ? ("),
])
rep("src/features/chat/screen/ChatDock.tsx", [
    ("      {!fade ? (", f"      {{!fade || {off('dockfade')} ? ("),
    ("""        {member ? (
          <RowLookContext.Provider value={rowLook}>
            <AskDock""", f"""        {{member && !({off('askdock')}) ? (
          <RowLookContext.Provider value={{rowLook}}>
            <AskDock"""),
])
rep("src/features/shared/GroupFace.tsx", [
    ("  if (!n)\n    return (", f"  if ({off('mosaic')}) return <View style={{box}} />;\n  if (!n)\n    return ("),
])
print("flags in place")
