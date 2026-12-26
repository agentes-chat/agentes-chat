
const recent = [];
let printing = null;
const add = (line) => {
  const at = Date.now();
  recent.push([at, line]);
  while (recent.length > 400) recent.shift();
};
globalThis.__walkSay = (line, at) => {
  add(line);
  if (at !== undefined) recent[recent.length - 1][0] = at;
};
globalThis.__walkPrint = (why) => {
  if (printing) return;
  const from = Date.now();
  printing = setTimeout(() => {
    printing = null;
    console.log(`[perf] keys ---- ${why} ${from % 1000000}`);
    for (const [at, line] of [...recent].sort((a, b) => a[0] - b[0])) {
      if (at > from - 260 && at < from + 420) console.log(`[perf] keys ${at % 1000000} ${line}`);
    }
  }, 700);
};
const nameOf = (fiber) => {
  const type = fiber.type;
  const one = type && (type.displayName || type.name || (type.render && type.render.name) || (type.type && type.type.name));
  return typeof type === "string" ? type : one || `tag${fiber.tag}`;
};
const drew = (next, prev, into) => {
  if (into.length > 60) return;
  if (!prev) {
    into.push(`+${nameOf(next)}`);
    return;
  }
  if (next === prev) return;
  if ((next.flags & 1) === 1 && [0, 1, 11, 14, 15].includes(next.tag)) {
    const props = next.memoizedProps;
    const was = prev.memoizedProps;
    const which = props !== was && props && was ? Object.keys(props).filter((k) => props[k] !== was[k]).slice(0, 4) : [];
    into.push(`${nameOf(next)}${which.length ? `(${which.join(",")})` : "*"}`);
  }
  if (next.child !== prev.child) {
    let child = next.child;
    while (child) {
      drew(child, child.alternate, into);
      child = child.sibling;
    }
  }
};
globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  renderers: new Map(),
  supportsFiber: true,
  isDisabled: false,
  inject: () => 1,
  onCommitFiberUnmount() {},
  onPostCommitFiberRoot() {},
  setStrictMode() {},
  checkDCE() {},
  onCommitFiberRoot(_id, root) {
    try {
      const into = [];
      drew(root.current, root.current.alternate, into);
      add(`commit ${into.join(" ").slice(0, 700)}`);
    } catch (error) {
      add(`commit ? ${error}`);
    }
  },
};
