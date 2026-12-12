import type { RunAuthority } from "../authority";

/**
 * Whether a read's arguments name only what an outside run is about (`RoutineBrief.about`, ADR 0294): the person
 * outside who wrote, as a server verified them, and the items that started the run. Such a read of an app that keeps
 * other people's records runs unasked: an email routine looking its sender up in a CRM, a desk reading the email
 * that started it.
 *
 * An allowlist, not a guess: every value, at any depth, must be one of the run's identifiers whole (an address, a
 * phone number in any format, an item's id), where those items sit (`within`, never alone), or a benign option
 * (`BENIGN`: `user_id: "me"`, a small page size, a format, a mailbox label). Anything else (a search, a query, SQL, a
 * filter or formula, any other word or key) asks as any such read does, even when it mentions the run's identifiers:
 * a mention is no match (`not from:x`, `x OR 1=1`, `-- x`). At least one of the run's identifiers must be there.
 */
export function readsOnlyAbout(authority: RunAuthority | null, input: Record<string, unknown>): boolean {
  const brief = authority && authority.kind !== "person" ? authority.brief : undefined;
  if (!brief?.inbound || !brief.about?.length) return false;
  const about = new Set(brief.about.map((v) => v.trim().toLowerCase()));
  const aboutPhones = new Set(brief.about.map(phoneOf).filter((p): p is string => p !== null));
  const within = new Set((brief.within ?? []).map((v) => v.trim().toLowerCase()));
  let named = false;
  const clean = (key: string, value: unknown): boolean => {
    const benign = BENIGN.get(key);
    if (benign) return benign(value);
    if (Array.isArray(value)) return value.length > 0 && value.every((v) => clean(key, v));
    if (value && typeof value === "object") {
      return Object.entries(value as Record<string, unknown>).every(([k, v]) => clean(k, v));
    }
    if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
    if (typeof value !== "string" || EXPRESSION.test(key)) return false;
    const whole = value.trim().toLowerCase();
    const phone = phoneOf(value);
    if (about.has(whole) || (phone !== null && aboutPhones.has(phone))) {
      named = true;
      return true;
    }
    return within.has(whole);
  };
  return Object.entries(input).every(([k, v]) => clean(k, v)) && named;
}

/** Keys whose value is a query or an expression: never a match, whatever it holds. */
const EXPRESSION = /sql|query|^q$|search|filter|formula|where|jql|expr|text/i;

const count = (max: number) => (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
const oneOf = (values: readonly unknown[]) => (v: unknown) => values.includes(v);
const listOf = (values: readonly unknown[]) => (v: unknown) => Array.isArray(v) && v.every(oneOf(values));
const FORMATS = oneOf(["full", "metadata", "minimal", "raw", "json", true, false]);
const LABELS = listOf(["INBOX", "UNREAD", "IMPORTANT", "SENT", "STARRED"]);

/**
 * Options an app's read takes beside an id (Composio's defaults among them), each only with a value that names
 * nobody. A `Map`: an object's inherited keys (`toString`) would pass as options.
 */
const BENIGN = new Map<string, (v: unknown) => boolean>([
  ["user_id", (v) => v === "me"],
  ["userId", (v) => v === "me"],
  ["limit", count(100)],
  ["max_results", count(100)],
  ["page_size", count(100)],
  ["per_page", count(100)],
  ["page", count(1000)],
  ["offset", count(1000)],
  ["format", FORMATS],
  ["response_format", FORMATS],
  ["include_payload", FORMATS],
  ["label_ids", LABELS],
  ["labelIds", LABELS],
  ["fields", (v) => Array.isArray(v) && v.every((f) => typeof f === "string" && /^[a-z_][a-z0-9_]{0,40}$/.test(f))],
]);

/** A phone number's digits (7 to 15, an optional leading +), else null. */
function phoneOf(value: string): string | null {
  if (!/^\+?[\d\s().-]{7,20}$/.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}
