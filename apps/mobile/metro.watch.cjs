/**
 * Test branches only: what holds the JavaScript thread as the app opens. Loaded by Metro's config, it rewrites four
 * libraries on the runner so that each module's evaluation, each component's render, each commit phase, each effect and
 * each native module asked for is timed with its own time (what it waited on taken out), and says it once the launch is
 * over: `[perf] spans [[kind, name, start, total, own]…]`, in ms since the bundle's start. Module numbers are told in
 * $RUNNER_TEMP/timing/ids-<pid>.txt.
 */
const fs = require("node:fs");
const path = require("node:path");

const LEAST = 3;
const MARK = "/* launch watch */";

function edit(file, edits) {
  const from = fs.readFileSync(file, "utf8");
  if (from.includes(MARK)) return;
  let text = from;
  for (const [old, now] of edits) {
    if (text.split(old).length !== 2) throw new Error(`${file}: not once: ${old.slice(0, 80)}`);
    text = text.replace(old, () => now);
  }
  // A new file in its place: the store's copies are hard links.
  fs.writeFileSync(`${file}.new`, `${text}\n${MARK}\n`);
  fs.renameSync(`${file}.new`, file);
}

/** The timer, defined with Metro's own loader, before anything else runs. */
const TIMER = `
var __watchNow = global.nativePerformanceNow || Date.now;
var __watchFrom = __watchNow();
var __watchOpen = [];
var __watchSpans = [];
var __watchTold = false;
global.__watch = {
  open: function (kind, name) {
    __watchOpen.push([kind, name, __watchNow(), 0]);
  },
  close: function () {
    var span = __watchOpen.pop();
    var total = __watchNow() - span[2];
    var parent = __watchOpen[__watchOpen.length - 1];
    if (parent) parent[3] += total;
    if (span[2] - __watchFrom < 9000 && (total - span[3] >= ${LEAST} || (span[0] !== "mod" && span[0] !== "render" && total >= ${LEAST})))
      __watchSpans.push([span[0], span[1], Math.round((span[2] - __watchFrom) * 10) / 10, Math.round(total * 10) / 10, Math.round((total - span[3]) * 10) / 10]);
    if (!__watchTold && typeof global.setTimeout === "function" && __watchOpen.length === 0) {
      __watchTold = true;
      global.setTimeout(function () {
        for (var i = 0; i < __watchSpans.length; i += 25) console.log("[perf] spans " + JSON.stringify(__watchSpans.slice(i, i + 25)));
        console.log("[perf] spansFrom " + JSON.stringify({ count: __watchSpans.length }));
      }, 10000);
    }
  },
};
`;

/** `function name(` renamed, and one of that name that times it. `as` is the span's kind and name, from its arguments. */
const timed = (name, args, as) => [
  `\nfunction ${name}(`,
  `
function ${name}(${args}) {
  global.__watch.open(${as});
  try {
    return ${name}__untimed(${args});
  } finally {
    global.__watch.close();
  }
}
function ${name}__untimed(`,
];

function store(root, pattern) {
  const dir = path.join(root, "node_modules/.bun");
  return fs
    .readdirSync(dir)
    .filter((entry) => pattern.test(entry))
    .map((entry) => path.join(dir, entry, "node_modules"));
}

module.exports = function watch(config, projectRoot) {
  const root = path.resolve(projectRoot, "../..");
  if (process.env.LAUNCH_WATCH_DRY !== "1") {
    // The bundle carries Expo's own module loader, not Metro's.
    for (const modules of store(root, /^@expo\+cli@/))
      edit(path.join(modules, "@expo/cli/build/metro-require/require.js"), [
        ["if (__DEV__ || !global[`${__METRO_GLOBAL_PREFIX__}__d`]) {", `${TIMER}\nif (__DEV__ || !global[\`\${__METRO_GLOBAL_PREFIX__}__d\`]) {`],
        [
          "factory?.(global, metroRequire, metroImportDefault, metroImportAll, moduleObject, moduleObject.exports, dependencyMap);",
          `global.__watch.open("mod", moduleId);
        try {
            factory?.(global, metroRequire, metroImportDefault, metroImportAll, moduleObject, moduleObject.exports, dependencyMap);
        } finally {
            global.__watch.close();
        }`,
        ],
      ]);
    const native = path.dirname(fs.realpathSync(path.join(projectRoot, "node_modules/react-native/package.json")));
    const NAME = `(typeof workInProgress.type === "function" ? workInProgress.type.displayName || workInProgress.type.name : typeof workInProgress.type === "string" ? workInProgress.type : workInProgress.type && (workInProgress.type.displayName || (workInProgress.type.render && workInProgress.type.render.name) || (workInProgress.type.type && workInProgress.type.type.name))) || "tag " + workInProgress.tag`;
    const EFFECT = NAME.replaceAll("workInProgress", "finishedWork");
    edit(path.join(native, "Libraries/Renderer/implementations/ReactFabric-prod.js"), [
      timed("beginWork", "current, workInProgress, renderLanes", `"render", ${NAME}`),
      timed("completeWork", "current, workInProgress, renderLanes", `"makes", ${NAME}`),
      timed("commitHookEffectListMount", "flags, finishedWork", `"effect", ${EFFECT}`),
      timed("performWorkOnRoot", "root, lanes, forceSync", `"work", lanes + (forceSync ? " sync" : "")`),
      timed("commitRoot", "root, finishedWork, lanes, spawnedLane, updatedLanes, suspendedRetryLanes, suspendedState", `"commit", String(lanes)`),
      timed("flushMutationEffects", "", `"commit", "mutation"`),
      timed("flushLayoutEffects", "", `"commit", "layout"`),
      timed("flushPassiveEffects", "", `"commit", "passive"`),
    ]);
    edit(path.join(native, "Libraries/TurboModule/TurboModuleRegistry.js"), [
      [
        `export function get<T extends TurboModule>(name: string): ?T {
  return requireModule<T>(name);`,
        `export function get<T extends TurboModule>(name: string): ?T {
  return timedModule<T>(name);`,
      ],
      [`  const module = requireModule<T>(name);`, `  const module = timedModule<T>(name);`],
      [
        `\nexport function getEnforcing<`,
        `
function timedModule<T extends TurboModule>(name: string): ?T {
  global.__watch.open("native", name);
  try {
    return requireModule<T>(name);
  } finally {
    global.__watch.close();
  }
}

export function getEnforcing<`,
      ],
    ]);
    for (const modules of store(root, /^expo-modules-core@/)) {
      const dir = path.join(modules, "expo-modules-core");
      for (const file of ["src/requireNativeModule.ts", "build/requireNativeModule.js"]) {
        if (!fs.existsSync(path.join(dir, file))) continue;
        const text = fs.readFileSync(path.join(dir, file), "utf8");
        if (text.includes(MARK)) continue;
        const now = text
          .replace(/export function requireOptionalNativeModule/, "function untimedNativeModule")
          .concat(
            file.endsWith(".ts")
              ? `
export function requireOptionalNativeModule<ModuleType = any>(moduleName: string): ModuleType | null {
  (globalThis as any).__watch.open("expo", moduleName);
  try {
    return untimedNativeModule<ModuleType>(moduleName);
  } finally {
    (globalThis as any).__watch.close();
  }
}
`
              : `
export function requireOptionalNativeModule(moduleName) {
  globalThis.__watch.open("expo", moduleName);
  try {
    return untimedNativeModule(moduleName);
  } finally {
    globalThis.__watch.close();
  }
}
`,
            `\n${MARK}\n`,
          );
        if (now === text || !text.includes("export function requireOptionalNativeModule")) throw new Error(`${file}: nothing to time`);
        fs.writeFileSync(path.join(dir, `${file}.new`), now);
        fs.renameSync(path.join(dir, `${file}.new`), path.join(dir, file));
      }
    }
  }
  // The names of functions and variables stay, for the spans to be read.
  const minified = config.transformer?.minifierConfig ?? {};
  config.transformer = {
    ...config.transformer,
    minifierConfig: { ...minified, mangle: false, keep_fnames: true, keep_classnames: true },
  };
  const made = config.serializer.createModuleIdFactory;
  const out = path.join(process.env.RUNNER_TEMP ?? "/tmp", "timing");
  fs.mkdirSync(out, { recursive: true });
  config.serializer.createModuleIdFactory = (...args) => {
    const idOf = made(...args);
    const told = new Set();
    return (file, ...rest) => {
      const id = idOf(file, ...rest);
      if (!told.has(id)) {
        told.add(id);
        fs.appendFileSync(path.join(out, `ids-${process.pid}.txt`), `${id} ${path.relative(root, String(file))}\n`);
      }
      return id;
    };
  };
  return config;
};
