/**
 * `agentes-runner hold <folder> <program> [args…]`: becomes the program, in that folder, once it can reach no socket
 * that listens on a name (Linux's `@…`, which no folder closes) and signal no process outside (`confine-linux.ts`).
 * Landlock does it, from Linux 6.12 on. Returns only when it couldn't: nothing was run then.
 */

const CREATE_RULESET = 444;
const RESTRICT_SELF = 446;
/** `LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET | LANDLOCK_SCOPE_SIGNAL`. */
const SCOPED = 3n;
const PR_SET_NO_NEW_PRIVS = 38;
const SIGPIPE = 13;

export async function hold(argv: readonly string[]): Promise<number> {
  const [folder, ...command] = argv;
  if (process.platform !== "linux" || !folder || !command.length) return 125;
  try {
    // Bun's own: under Node.js there is no way to these calls, and the runner knows by this failing.
    const { dlopen, FFIType, ptr } = await import("bun:ffi");
    const { i32, u64, i64, pointer } = FFIType;
    const open = (lib: string) =>
      dlopen(lib, {
        syscall: { args: [i64, u64, u64, u64], returns: i64 },
        prctl: { args: [i32, u64, u64, u64, u64], returns: i32 },
        signal: { args: [i32, pointer], returns: pointer },
        chdir: { args: [pointer], returns: i32 },
        setenv: { args: [pointer, pointer, i32], returns: i32 },
        execvp: { args: [pointer, pointer], returns: i32 },
      }).symbols;
    let libc: ReturnType<typeof open>;
    try {
      libc = open("libc.so.6");
    } catch {
      libc = open(`libc.musl-${process.arch === "arm64" ? "aarch64" : "x86_64"}.so.1`);
    }
    const text = (s: string) => Buffer.from(`${s}\0`);
    // No file or network rule: those are the root folder's work.
    const rules = new BigUint64Array([0n, 0n, SCOPED]);
    const ruleset = Number(libc.syscall(CREATE_RULESET, ptr(rules), rules.byteLength, 0));
    if (ruleset < 0) return 125;
    if (libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) !== 0) return 125;
    if (Number(libc.syscall(RESTRICT_SELF, ruleset, 0, 0)) !== 0) return 125;
    const at = text(folder);
    if (libc.chdir(ptr(at)) !== 0) {
      console.error(`${folder} isn't one of the folders this command may use`);
      return 126;
    }
    const name = text("PWD");
    libc.setenv(ptr(name), ptr(at), 1);
    // Bun ignores it, and what a process ignores the program it becomes ignores too.
    libc.signal(SIGPIPE, null);
    const words = command.map(text);
    const list = new BigUint64Array([...words.map((w) => BigInt(ptr(w))), 0n]);
    libc.execvp(ptr(words[0] as Buffer), ptr(list));
    console.error(`${command[0]}: not found`);
    return 127;
  } catch {
    return 125;
  }
}
