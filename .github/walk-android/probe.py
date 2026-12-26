"""Measuring only, on the test runner's own checkout: React's profiling renderer, and what each commit drew after a
touch. probe.py <root>"""
import os, sys
M = sys.argv[1] + "/apps/mobile"
R = os.path.realpath(M + "/node_modules/expo-router") + "/build"
N = os.path.realpath(M + "/node_modules/react-native") + "/Libraries/Renderer/implementations"
def put(path, text):
    os.unlink(path)
    open(path, "w").write(text)
def rep(path, pairs):
    s = open(path).read()
    for old, new in pairs:
        assert s.count(old) == 1, (path, s.count(old), old[:80])
        s = s.replace(old, new)
    put(path, s)
HOOK = """
if (!globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__) {
  globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers: new Map(), supportsFiber: true, isDisabled: false, checkDCE() {}, inject() { return 1; },
    onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, setStrictMode() {},
    onCommitFiberRoot(_id, root) { if (globalThis.__fibers) globalThis.__fibers(root); },
  };
}
"""
s = open(N + "/ReactFabric-profiling.js").read()
put(N + "/ReactFabric-profiling.js", s.replace('"use strict";', '"use strict";' + HOOK, 1))
rep(R + "/native-tabs/NativeTabsView.shared.js", [
 ("= hidden ? stableState : deferredState;", "= hidden && !globalThis.__old ? stableState : deferredState;\n    globalThis.__mark?.(`render key focused=${focusedIndex} shown=${deferredFocusedIndex}`);\n    (0, _react().useLayoutEffect)(()=>{ globalThis.__mark?.(`COMMIT shown=${deferredFocusedIndex}`); }, [deferredFocusedIndex]);"),
])
rep(R + "/native-tabs/NativeTabsView.android.js", [
 ("const onTabSelected = (0, _NativeTabsViewshared.useOnTabSelectedHandler)(props.onTabChange);", "const onTabSelected0 = (0, _NativeTabsViewshared.useOnTabSelectedHandler)(props.onTabChange);\n    const onTabSelected = (e)=>{ globalThis.__mark?.('native echo ' + e.nativeEvent.selectedScreenKey); onTabSelected0(e); };"),
])
rep(R + "/global-state/RoutingQueueDrainer.js", [
 ("        dequeue(intents);\n", "        globalThis.__mark?.('drain');\n        dequeue(intents);\n"),
])
rep(R + "/global-state/useNavigationTreeReducer.js", [
 ("                    resolution = (0, _getNavigationAction.getNavigateAction)(", "                    globalThis.__mark?.('path parse');\n                    resolution = (0, _getNavigationAction.getNavigateAction)("),
 ("                if (resolution.status === 'invalid') {", "                globalThis.__mark?.('path parsed');\n                if (resolution.status === 'invalid') {"),
])
rep(M + "/metro.config.js", [
 ("""      const found = resolveBase(context, moduleName, platform);
""", """      const found = resolveBase(context, moduleName, platform);
      if (found.type === "sourceFile" && found.filePath.endsWith("ReactFabric-prod.js"))
        return { type: "sourceFile", filePath: found.filePath.replace("ReactFabric-prod.js", "ReactFabric-profiling.js") };
"""),
])
rep(M + "/pictures/host.tsx", [
 ('import { usePathname, useSegments } from "expo-router";', 'import { router, usePathname, useSegments } from "expo-router";'),
 ('import { Keyboard, Platform, Settings } from "react-native";', 'import { BackHandler, Keyboard, Platform, Settings } from "react-native";'),
 ("const loadedAt = performance.now();\n", """const loadedAt = performance.now();
{
  // Local measuring: what happens between a press on the bar and the place in view, and what each commit drew.
  const p = globalThis as unknown as Record<string, unknown>;
  let marks: string[] = [];
  let t0 = 0;
  let seen = 0;
  const nameOf = (type: any): string =>
    typeof type === "string" ? type : (type?.displayName ?? type?.name ?? type?.render?.name ?? type?.type?.displayName ?? type?.type?.name ?? type?.type?.render?.name ?? "") || "?";
  const brief = (v: any): string => {
    if (v === null) return "null";
    if (typeof v === "function") return `fn ${v.name || ""}`;
    if (Array.isArray(v)) return `[${v.length}]`;
    if (v instanceof Map) return `Map(${v.size})`;
    if (typeof v === "object") return `{${Object.keys(v).slice(0, 7).join(",")}}`;
    return String(v).slice(0, 40);
  };
  // Why a component drew: the state or store that changed, the contexts, or the props its parent gave it.
  const whyOf = (fiber: any): string => {
    const was = fiber.alternate;
    if (!was) return "new";
    const out: string[] = [];
    if (fiber.tag === 0 || fiber.tag === 11 || fiber.tag === 14 || fiber.tag === 15) {
      let a = was.memoizedState;
      let b = fiber.memoizedState;
      let i = 0;
      while (a && b && typeof b === "object" && "memoizedState" in b) {
        if (b.queue && a.memoizedState !== b.memoizedState) out.push(`#${i} ${brief(a.memoizedState)} -> ${brief(b.memoizedState)}`);
        a = a.next;
        b = b.next;
        i++;
      }
    }
    let ca = was.dependencies?.firstContext;
    let cb = fiber.dependencies?.firstContext;
    while (ca && cb) {
      if (ca.memoizedValue !== cb.memoizedValue && ca.context === cb.context) out.push(`ctx ${cb.context.displayName ?? cb.context.Provider?.displayName ?? ""} ${brief(ca.memoizedValue)} -> ${brief(cb.memoizedValue)}`);
      ca = ca.next;
      cb = cb.next;
    }
    return out.join(" & ");
  };
  p.__fibers = (root: any) => {
    if (!t0) return;
    const reasons = new Map<string, number>();
    const from = seen;
    const now = performance.now();
    const self = new Map<string, [number, number]>();
    const whole = new Map<string, [number, number]>();
    let drew = 0;
    let first = Number.POSITIVE_INFINITY;
    const walk = (fiber: any, inside: ReadonlySet<string>) => {
      let children = 0;
      const fn = fiber.tag === 0 || fiber.tag === 1 || fiber.tag === 11 || fiber.tag === 14 || fiber.tag === 15;
      const name = fn ? nameOf(fiber.type) : fiber.tag === 5 ? "<host>" : "";
      const worked = (fiber.flags & 1) === 1;
      const next = fn && worked && name.length > 1 ? new Set(inside).add(name) : inside;
      for (let c = fiber.child; c; c = c.sibling) {
        if (c.actualStartTime > from) {
          children += c.actualDuration ?? 0;
          walk(c, next);
        }
      }
      if (fiber.actualStartTime > 0) first = Math.min(first, fiber.actualStartTime);
      const own = Math.max(0, (fiber.actualDuration ?? 0) - children);
      const key = name || `tag${fiber.tag}`;
      const s = self.get(key) ?? [0, 0];
      s[0] += own;
      if (worked || !fn) s[1]++;
      self.set(key, s);
      if (fn && worked) {
        const why = whyOf(fiber);
        if (why) reasons.set(`${name}: ${why}`, (reasons.get(`${name}: ${why}`) ?? 0) + 1);
        drew++;
        if (!inside.has(name)) {
          const w = whole.get(name) ?? [0, 0];
          w[0] += fiber.actualDuration ?? 0;
          w[1]++;
          whole.set(name, w);
        }
      }
    };
    walk(root.current, new Set());
    seen = now;
    const top = (m: Map<string, [number, number]>, n: number) =>
      [...m].filter(([, v]) => v[0] >= 4).sort((a, b) => b[1][0] - a[1][0]).slice(0, n).map(([k, v]) => `${k}x${v[1]}=${Math.round(v[0])}`).join(" ");
    marks.push(`${Math.round(now - t0)} DREW ${drew} comps ${Math.round(root.current.actualDuration ?? 0)}ms from ${Math.round(first - t0)}\\n   self: ${top(self, 26)}\\n   whole: ${top(whole, 34)}\\n${[...reasons].filter(([k]) => !k.endsWith(": new")).slice(0, 90).map(([k, n]) => `   why x${n} ${k}`).join("\\n")}\\n  `);
    seen = performance.now();
  };
  p.__t0 = (name: string, touch?: number) => {
    t0 = performance.now();
    seen = t0;
    marks = [`${name}${touch ? ` (touch ${Math.round(t0 - touch)} ms before)` : ""}`];
    setTimeout(() => {
      const all = marks;
      marks = [];
      t0 = 0;
      for (const mark of all) for (const line of mark.split("\\n")) if (line.trim()) console.log(`[probe] ${line}`);
      console.log(`[probe] end ${name}`);
    }, 9000);
  };
  p.__mark = (name: string) => {
    if (t0) marks.push(`${Math.round(performance.now() - t0)} ${name}`);
  };
  const start = p.__t0 as (name: string) => void;
  for (const how of ["push", "navigate", "replace"] as const) {
    const go = router[how];
    router[how] = ((...args: Parameters<typeof go>) => {
      start(`${how} ${JSON.stringify(args[0]).slice(0, 90)}`);
      const said = go(...args);
      (p.__mark as (n: string) => void)("asked");
      return said;
    }) as typeof go;
  }
  const listen = BackHandler.addEventListener.bind(BackHandler);
  let backAt = 0;
  BackHandler.addEventListener = (event, handler) =>
    listen(event, () => {
      if (performance.now() - backAt > 1000) {
        backAt = performance.now();
        start("back");
      }
      return handler();
    });
}
"""),
 ("  const shot = shotOf(url);\n", "  (globalThis as unknown as Record<string, unknown>).__old = /[?&]old=1/.test(url);\n  const shot = shotOf(url);\n"),
])
rep(M + "/src/features/tabs/use-bar.ts", [
 ("  useFocusEffect(useCallback(() => bar?.arrive(tab), [bar, tab]));", "  useFocusEffect(useCallback(() => { (globalThis as unknown as { __mark?: (n: string) => void }).__mark?.(`focus ${tab}`); bar?.arrive(tab); }, [bar, tab]));"),
])
rep(M + "/src/features/tabs/BarPlaces.tsx", [
 ("  const pick = (i: number) => {\n", "  const pick = (i: number, touch?: number) => {\n    (globalThis as unknown as { __t0?: (n: string, t?: number) => void }).__t0?.(`pick ${BAR_TABS[i]}`, touch);\n"),
 ("onPress={() => pick(i)}", "onPress={(e) => pick(i, (e.nativeEvent as unknown as { timestamp?: number }).timestamp)}"),
 ("      control.tabs.get()?.(BAR_ROUTE[place]);\n", "      control.tabs.get()?.(BAR_ROUTE[place]);\n      (globalThis as unknown as { __mark?: (n: string) => void }).__mark?.(\"asked the native tabs\");\n"),
])
print("probe on")
