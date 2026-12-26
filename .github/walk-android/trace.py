"""Measuring only, on the test runner's own checkout: every scroll the list asks for, every size and inset it hears,
with its time. trace.py <root>"""
import os, sys
M = sys.argv[1] + "/apps/mobile"
L = os.path.realpath(M + "/node_modules/@legendapp/list")


def put(path, text):
    os.unlink(path)
    open(path, "w").write(text)


def rep(path, pairs):
    s = open(path).read()
    for old, new in pairs:
        assert s.count(old) == 1, (path, s.count(old), old[:90])
        s = s.replace(old, new)
    put(path, s)


SAY = 'const __lt = (...a) => { if (globalThis.__ltOn !== false) console.log("[lt] " + performance.now().toFixed(0) + " " + a.join(" ")); };\n'
N = "((v) => typeof v === 'number' ? Math.round(v * 10) / 10 : v)"
for ext in ("mjs", "js"):
    f = f"{L}/react-native.{ext}"
    s = open(f).read()
    if ext == "js":
        s = s.replace("'use strict';", "'use strict';\n" + SAY, 1)
    else:
        # After the imports: hoisted anyway, the const only has to come before its first use at run time.
        at = s.index("\n// src/")
        s = s[:at] + "\n" + SAY + s[at:]
    put(f, s)
    rep(f, [
        ("  scroller.scrollTo({ animated: isAnimated, ...getNativeScrollPoint(ctx, offset, horizontal) });\n",
         f"  __lt('CMD', 'anim=' + isAnimated, 'to=' + {N}(offset), 'from=' + {N}(state.scroll), 'content=' + {N}(getContentSize(ctx)), 'view=' + {N}(state.scrollLength), 'inset=' + {N}(state.contentInsetOverride?.bottom));\n"
         "  scroller.scrollTo({ animated: isAnimated, ...getNativeScrollPoint(ctx, offset, horizontal) });\n"),
        ("  scroller == null ? void 0 : scroller.scrollTo({ animated: false, x, y: state.props.horizontal ? 0 : offset });\n",
         f"  __lt('STOP', 'at=' + {N}(offset));\n"
         "  scroller == null ? void 0 : scroller.scrollTo({ animated: false, x, y: state.props.horizontal ? 0 : offset });\n"),
        ("  const reportContentInset = (inset, follow = true) => {\n",
         "  const reportContentInset = (inset, follow = true) => {\n"
         f"    __lt('INSET', {N}(inset?.bottom), follow ? 'follow' : 'quiet', 'scroll=' + {N}(state.scroll));\n"),
        ("  requestAdjust(add) {\n", f"  requestAdjust(add) {{\n    __lt('ADJUST', {N}(add), 'scroll=' + {N}(this.ctx.state.scroll));\n"),
        ('  let newScroll = event.nativeEvent.contentOffset[state.props.horizontal ? "x" : "y"];\n',
         '  let newScroll = event.nativeEvent.contentOffset[state.props.horizontal ? "x" : "y"];\n'
         f"  if (!state.props.horizontal) __lt('scroll', {N}(newScroll), 'size=' + {N}(event.nativeEvent.contentSize?.height), 'view=' + {N}(event.nativeEvent.layoutMeasurement?.height));\n"),
        ("function reaimEndGlide(ctx, cut) {\n", "function reaimEndGlide(ctx, cut) {\n  __lt('REAIM', 'cut=' + !!cut);\n"),
        ("function scrollToFallbackOffset(ctx, offset, animated = false) {\n",
         f"function scrollToFallbackOffset(ctx, offset, animated = false) {{\n  __lt('FALLBACK', {N}(offset), 'anim=' + animated);\n"),
        ("function setFooterSize(ctx, size) {\n", f"function setFooterSize(ctx, size) {{\n  __lt('FOOTER', {N}(size));\n"),
        ("function setHeaderSize(ctx, size) {\n", f"function setHeaderSize(ctx, size) {{\n  __lt('HEADER', {N}(size));\n"),
        ("function setSize(ctx, itemKey, size, notifyTotalSize = true) {\n",
         "function setSize(ctx, itemKey, size, notifyTotalSize = true) {\n"
         f"  {{ const was = ctx.state.sizes.get(itemKey); if (was !== size) __lt('size', String(itemKey).slice(0, 26), {N}(was), '->', {N}(size), 'n=' + (ctx.state.indexByKey?.get?.(itemKey))); }}\n"),
        ("    const run = () => {\n      var _a4, _b2;\n      if (state.maintainingScrollAtEnd !== pendingState) return;\n",
         "    __lt('MAINTAIN', pendingState);\n"
         "    const run = () => {\n      var _a4, _b2;\n      if (state.maintainingScrollAtEnd !== pendingState) return;\n"),
    ])
rep(M + "/src/features/chat/screen/useDockFollow.ts", [
    ("      if (height === dock.get()) return;\n", '      if (height === dock.get()) return;\n      console.log(`[lt] ${performance.now().toFixed(0)} BOX ${dock.get().toFixed(1)} -> ${height.toFixed(1)}`);\n'),
])
rep(M + "/pictures/host.tsx", [
    ("const loadedAt = performance.now();\n", """const loadedAt = performance.now();
{
  const asked = /[?&]off=([^&#]*)/.exec(Linking.getLinkingURL() ?? "")?.[1] ?? "";
  const names = new Set(decodeURIComponent(asked).split(".").filter(Boolean));
  (globalThis as any).__OFF = (name: string) => names.has(name);
  console.log(`[pictures] off ${[...names].join(" ") || "nothing"}`);
}
"""),
])
rep(M + "/src/features/chat/ask-store.ts", [
    ("    this.dock = { entries, front, folded, flash: this.flash };\n",
     '    this.dock = { entries, front, folded, flash: this.flash };\n    console.log(`[lt] ${performance.now().toFixed(0)} DOCK ${entries.length} folded=${folded}`);\n'),
])
rep(M + "/src/features/chat/screen/ChatList.tsx", [
    ("      listPlaced.set(true);\n", '      listPlaced.set(true);\n      console.log(`[lt] ${performance.now().toFixed(0)} SHOWN`);\n'),
])
K = os.path.realpath(M + "/node_modules/react-native-keyboard-controller") + "/src/components"
UI = '`[lt] ui ${performance.now().toFixed(1)} '
rep(K + "/utils/safeScrollTo.ts", [
    ("  scrollTo(animatedRef, x, y, animated);\n", "  console.log(" + UI + "KBGO to=${y.toFixed(2)}${animated ? ' animated' : ''}`);\n  scrollTo(animatedRef, x, y, animated);\n"),
])
rep(K + "/hooks/useScrollState.ts", [
    ("    offset.value = event.contentOffset.y;\n",
     "    if (Math.abs(offset.value - event.contentOffset.y) > 0.2 || Math.abs(size.value.height - event.contentSize.height) > 0.2 || Math.abs(layout.value.height - event.layoutMeasurement.height) > 0.2)\n"
     "      console.log(" + UI + "KBHEARD ${event.contentOffset.y.toFixed(2)} size=${event.contentSize.height.toFixed(1)} view=${event.layoutMeasurement.height.toFixed(1)}`);\n"
     "    offset.value = event.contentOffset.y;\n"),
])
f = K + "/KeyboardChatScrollView/useChatKeyboard/index.ts"
rep(f, [(f'      {name}: (e) => {{\n        "worklet";\n', f'      {name}: (e) => {{\n        "worklet";\n\n        console.log(' + UI + f'KEYS {name} h=${{e.height.toFixed(1)}} d=${{e.duration}} room=${{extraContentPadding.value.toFixed(1)}} at=${{scroll.value.toFixed(1)}}`);\n') for name in ("onStart", "onMove", "onEnd")])
rep(K + "/KeyboardChatScrollView/useExtraContentPadding/index.ts", [
    ("      const rawDelta = current - previous;\n", "      const rawDelta = current - previous;\n\n      if (rawDelta !== 0) console.log(" + UI + "ROOM ${previous.toFixed(1)} -> ${current.toFixed(1)}`);\n"),
])
rep(M + "/src/features/chat/list-end.ts", [
    ('import { scheduleOnUI } from "react-native-worklets";\n', 'import { runOnUISync, scheduleOnUI } from "react-native-worklets";\n'),
    ("      dock.set(height);\n", "      console.log(" + UI + "PUT ${height.toFixed(1)} ${how}`);\n      dock.set(height);\n"),
    ("  const dock = useSharedValue(() => box.get());\n",
     "  const dock = useSharedValue(() => box.get());\n"
     "  useEffect(() => {\n"
     '    const ui = runOnUISync(() => {\n      "worklet";\n      return performance.now();\n    });\n'
     "    console.log(`[lt] ${performance.now().toFixed(0)} SYNC js=${performance.now().toFixed(1)} ui=${ui.toFixed(1)}`);\n"
     "  }, []);\n"),
])
print("traced")
