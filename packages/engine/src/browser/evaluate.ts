/**
 * `browser_evaluate` (ADR 0040, `BROWSER_EVALUATE`): one JavaScript expression run in the agent's current page through
 * the runner's own `eval` command. The runner is not changed: what bounds the call lives here, on the server.
 */
import type { BrowserBatchCommand } from "@agenteschat/adapters";
import { redactCredentials } from "../tool-detail";

/** What the page's answer to the model holds at most (characters). */
export const EVALUATE_MAX_CHARS = 40_000;
/** The expression's own size: it travels base64 inside one runner command (`BROWSER_LIMITS.args`). */
export const EVALUATE_MAX_EXPRESSION = 16_000;
/** The page gives up on a result that doesn't settle in this long; the runner's wait follows it. */
export const EVALUATE_PAGE_SECONDS = 10;
export const EVALUATE_COMMAND_SECONDS = EVALUATE_PAGE_SECONDS + 5;
/** The page cuts its own answer here, so a huge value never crosses the socket whole (masked before it is cut again). */
const PAGE_CUT_CHARS = EVALUATE_MAX_CHARS * 2;

const b64 = (js: string) => Buffer.from(js, "utf8").toString("base64");
const evalCommand = (js: string, seconds: number): BrowserBatchCommand => ({
  command: "eval",
  args: ["-b", b64(js)],
  timeoutSeconds: seconds,
});

/** The expression, awaited, serialised as JSON in the page and cut there; failures and time-outs come back as text. */
export const evaluateCommand = (expression: string): BrowserBatchCommand =>
  evalCommand(
    `(async () => {
      const cut = ${PAGE_CUT_CHARS};
      try {
        const value = await Promise.race([
          (async () => (${expression}\n))(),
          new Promise((_, no) => setTimeout(() => no(new Error("the script took longer than ${EVALUATE_PAGE_SECONDS} seconds")), ${EVALUATE_PAGE_SECONDS * 1000})),
        ]);
        let text;
        try { text = JSON.stringify(value); } catch (e) { text = String(value); }
        if (text === undefined) text = String(value);
        return JSON.stringify({ ok: true, text: text.slice(0, cut), length: text.length });
      } catch (e) {
        return JSON.stringify({ ok: false, error: String((e && e.message) || e).slice(0, 500) });
      }
    })()`,
    EVALUATE_COMMAND_SECONDS,
  );

/** What a runner's `eval` answer holds as text (a string, or an object with the value as `result`). */
function answerText(data: unknown): string | null {
  if (typeof data === "string") return data;
  if (data && typeof data === "object") {
    const result = (data as Record<string, unknown>).result;
    if (typeof result === "string") return result;
    if (result !== undefined && result !== null) return JSON.stringify(result);
  }
  return null;
}

function parsed(data: unknown): Record<string, unknown> | null {
  const text = answerText(data);
  if (text === null) return null;
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** An `evaluateCommand` answer: its text (masked, cut to the cap, with a note when cut) or the page's error. */
export function evaluated(data: unknown): { ok: true; text: string; cut: boolean } | { ok: false; error: string } {
  const v = parsed(data);
  if (!v) return { ok: false, error: "The page gave no result." };
  if (v.ok !== true) return { ok: false, error: redactCredentials(String(v.error ?? "The script failed.")) };
  // Masked whole, then cut: a key split at the cap would otherwise slip past the masks.
  const masked = redactCredentials(String(v.text ?? ""));
  // The page cut its own answer already when the value was far longer.
  const pageCut = typeof v.length === "number" && v.length > String(v.text ?? "").length;
  if (masked.length <= EVALUATE_MAX_CHARS) return { ok: true, text: masked, cut: pageCut };
  // Never half a surrogate pair at the cut.
  const end = /[\uD800-\uDBFF]/.test(masked[EVALUATE_MAX_CHARS - 1] ?? "")
    ? EVALUATE_MAX_CHARS - 1
    : EVALUATE_MAX_CHARS;
  return { ok: true, text: masked.slice(0, end), cut: true };
}

/** A secret or a person's hands asked in a browser a script ran in (`createScriptGuard`). */
export const SCRIPTED_TEXT =
  "A script ran in your browser since it last started, so nothing was typed or asked: it could read what goes in next. Close your browser (browser_close; logins stay), open the page again and do it there.";

/**
 * What keeps a script and a credential apart in an agent's own browser (ADR 0040 addendum of 2026-12-01): one Chrome,
 * from one `browser_close` to the next. A script can leave listeners behind, in that page or in a same-site tab it
 * opened, that would read what is typed next; and it can read back what was typed before. So:
 * - after a script ran, no secret is typed and no person is asked in, until the browser restarts;
 * - after a secret was typed (or a person had the browser, which `handedBackSince` tells), no script runs until then.
 * A browser this server never saw restart (it started before the server did) may hold either: no script runs in it
 * until the agent closes it once. Kept in memory per agent browser (`screenKey`); a restart forgets toward refusing.
 */
export function createScriptGuard(now: () => number = Date.now) {
  const kept = new Map<string, { scripted: boolean; typed: boolean; since: Date }>();
  return {
    /** When this browser last restarted clean, or null when it may hold a secret or a person's input. */
    cleanSince(key: string): Date | null {
      const s = kept.get(key);
      return s && !s.typed ? s.since : null;
    },
    /** Whether a script ran in this browser since it last restarted. */
    scripted(key: string): boolean {
      return kept.get(key)?.scripted === true;
    },
    ran(key: string) {
      const s = kept.get(key);
      if (s) s.scripted = true;
    },
    typed(key: string) {
      const s = kept.get(key);
      if (s) s.typed = true;
    },
    /** The agent closed its browser: no page, script or typed value of before is left in it. */
    closed(key: string) {
      kept.set(key, { scripted: false, typed: false, since: new Date(now()) });
    },
  };
}
