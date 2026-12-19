/**
 * A Charm's clock in its person's time zone (ADR 0295). The firmware's C library has no zone database: it takes a
 * POSIX TZ rule ("<-03>3", "<-05>5<-04>,M3.2.0/2,M11.1.0/2"), which the server works out here from the IANA zone, for
 * the current year, and sends in `ready.tz` with the zone's name. A zone whose rules this format can't hold (more than
 * two changes in the year) gets its offset of now, with no daylight saving: right until its next change, and the Charm
 * gets a fresh rule every time it connects.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The zone's offset from UTC at instant `t`, in minutes (east positive: São Paulo is -180). */
export function zoneOffsetMinutes(zone: string, t: number): number {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    formatters.set(zone, f);
  }
  const part: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(t))) if (p.type !== "literal") part[p.type] = Number(p.value);
  const wall = Date.UTC(part.year ?? 1970, (part.month ?? 1) - 1, part.day ?? 1, part.hour ?? 0, part.minute ?? 0);
  return Math.round((wall - Math.floor(t / 60_000) * 60_000) / 60_000);
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/** `<-03>`, `<+0530>`: the zone's name in the rule, its offset as written (POSIX needs one of 3+ characters). */
const nameOf = (offset: number) => {
  const a = Math.abs(offset);
  const hh = String(Math.floor(a / 60)).padStart(2, "0");
  const mm = a % 60 ? String(a % 60).padStart(2, "0") : "";
  return `<${offset < 0 ? "-" : "+"}${hh}${mm}>`;
};

/** POSIX counts west of UTC as positive: -180 (UTC-3) is `3`, +330 is `-5:30`. */
const posixOffset = (offset: number) => {
  const west = -offset;
  const a = Math.abs(west);
  return `${west < 0 ? "-" : ""}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, "0")}` : ""}`;
};

/** `M3.2.0/2`: the change's month, week of the month (5: the last), weekday and local time before the change. */
function ruleOf(change: number, before: number) {
  const local = new Date(change + before * MINUTE);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth() + 1;
  const d = local.getUTCDate();
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const week = d + 7 > days ? 5 : Math.ceil(d / 7);
  const h = local.getUTCHours();
  const mi = local.getUTCMinutes();
  return `M${m}.${week}.${local.getUTCDay()}/${h}${mi ? `:${String(mi).padStart(2, "0")}` : ""}`;
}

/** The first minute after `from` (with offset `was`) at which the zone's offset is no longer `was`. */
function changeAfter(zone: string, from: number, to: number, was: number) {
  let lo = from;
  let hi = to;
  while (hi - lo > MINUTE) {
    const mid = lo + Math.floor((hi - lo) / 2 / MINUTE) * MINUTE;
    if (zoneOffsetMinutes(zone, mid) === was) lo = mid;
    else hi = mid;
  }
  return hi;
}

const rules = new Map<string, string>();

/** The POSIX TZ rule of an IANA zone for the year of `now` (see the module's comment). */
export function posixTz(zone: string, now = new Date()): string {
  const year = now.getUTCFullYear();
  const key = `${zone}@${year}`;
  const known = rules.get(key);
  if (known) return known;
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  const changes: { at: number; before: number; after: number }[] = [];
  let was = zoneOffsetMinutes(zone, start);
  for (let t = start + DAY; t <= end; t += DAY) {
    const off = zoneOffsetMinutes(zone, t);
    if (off === was) continue;
    changes.push({ at: changeAfter(zone, t - DAY, t, was), before: was, after: off });
    was = off;
  }
  let rule: string;
  if (changes.length === 2 && changes[0]?.before === changes[1]?.after) {
    const [a, b] = changes as [(typeof changes)[0], (typeof changes)[0]];
    const std = Math.min(a.before, a.after);
    const dst = Math.max(a.before, a.after);
    const [on, off] = a.after === dst ? [a, b] : [b, a];
    rule =
      nameOf(std) +
      posixOffset(std) +
      nameOf(dst) +
      (dst - std === 60 ? "" : posixOffset(dst)) +
      `,${ruleOf(on.at, on.before)},${ruleOf(off.at, off.before)}`;
  } else {
    const off = zoneOffsetMinutes(zone, now.getTime());
    rule = nameOf(off) + posixOffset(off);
  }
  rules.set(key, rule);
  return rule;
}
