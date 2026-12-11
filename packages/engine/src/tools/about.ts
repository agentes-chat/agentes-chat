import type { RunAuthority } from "../authority";

/**
 * Whether a read's arguments name only what an outside run is about (`RoutineBrief.about`, ADR 0294): the person
 * outside who wrote, as a server verified them, and the items that started the run. Such a read of an app that keeps
 * other people's records runs unasked: an email routine looking its sender up in a CRM, a desk reading the email
 * that started it. It needs one of those identifiers, and nobody else's anywhere in its arguments: another address,
 * phone number or id, or words in a search (a name), and it asks as any such read does.
 *
 * ponytail: identifiers are told apart by their shape (an address, a phone number, a long digit run, an id with a
 * digit); a tool that takes a person by a bare word (a username) is held, never freed by mistake.
 */
export function readsOnlyAbout(authority: RunAuthority | null, input: Record<string, unknown>): boolean {
  const brief = authority && authority.kind !== "person" ? authority.brief : undefined;
  if (!brief?.inbound || !brief.about?.length) return false;
  const about = new Set(brief.about.map((v) => v.toLowerCase()));
  const aboutPhones = new Set(brief.about.map(phoneOf).filter((p): p is string => p !== null));
  const within = new Set((brief.within ?? []).map((v) => v.toLowerCase()));
  let named = false;
  const clean = (key: string, value: unknown): boolean => {
    if (Array.isArray(value)) return value.every((v) => clean(key, v));
    if (value && typeof value === "object") {
      return Object.entries(value as Record<string, unknown>).every(([k, v]) => clean(k, v));
    }
    if (typeof value === "number") value = String(value);
    if (typeof value !== "string" || SUB_ITEM.test(key)) return true;
    // A whole value the run is about (an issue's address): named as it is, before it is split into words.
    if (about.has(value.trim().toLowerCase())) {
      named = true;
      return true;
    }
    const searches = SEARCH.test(key);
    const ids = ID_KEY.test(key);
    for (const token of value.split(SEPARATORS)) {
      if (!token) continue;
      const lower = token.toLowerCase();
      const phone = phoneOf(token);
      if (about.has(lower) || (phone && aboutPhones.has(phone))) named = true;
      else if (within.has(lower) || (searches && OPERATORS.has(lower))) continue;
      else if (searches || ids || identifierLike(token)) return false;
    }
    return true;
  };
  return Object.entries(input).every(([k, v]) => k === "why" || clean(k, v)) && named;
}

/** Between the words of a value: spaces and query punctuation (an address keeps its `@` and dots). */
const SEPARATORS = /[\s,;:()"'<>=[\]{}|]+/;

/** A search's own words, which name nobody. */
const OPERATORS = new Set(["from", "to", "cc", "sender", "email", "in", "is", "and", "or", "not", "contact", "id"]);

/** Keys whose value is words to search for: every word there must be one of the run's identifiers or an operator. */
const SEARCH = /^q$|(query|search|terms?|keywords?|text|filter|names?|subject)$/i;

/** Keys whose value is an id (`id`, `chat_id`, `contactId`): whatever its shape, one of the run's or another's. */
const ID_KEY = /(^|[_-])ids?$|[a-z]Ids?$|^IDS?$/;

/** A part of an item a read already names (its attachment, a page of results): no person of its own. */
const SUB_ITEM = /attachment|cursor|page_?token|^after$|^before$/i;

/** A phone number's digits (7 to 15, an optional leading +), else null. */
function phoneOf(value: string): string | null {
  if (!/^\+?[\d\s().-]{7,20}$/.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

/** An address, a phone number, a long digit run, or an id: letters and digits, five or more, with a digit. */
const identifierLike = (token: string) =>
  token.includes("@") ||
  phoneOf(token) !== null ||
  (token.length >= 5 && /\d/.test(token) && !/^\d{4}-\d{2}-\d{2}/.test(token));
