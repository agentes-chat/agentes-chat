import type { Database } from "@agenteschat/db";
import { getOrgSettings } from "../management";

export type PockonWhen = ReturnType<Awaited<ReturnType<typeof pockonClock>>>;

/** A moment as the gadget writes it in its own language: numbers, in the workspace's time zone. */
export async function pockonClock(db: Database, orgId: string, userId: string) {
  const timeZone = (await getOrgSettings(db, userId, orgId).catch(() => null))?.timezone ?? "UTC";
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const read = (at: Date) => {
    const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, x.value]));
    const day = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
    return {
      day,
      d: Number(p.day),
      m: Number(p.month),
      weekday: new Date(day).getUTCDay(),
      time: `${p.hour}:${p.minute}`,
    };
  };
  return (at: Date, now = new Date()) => {
    const { day, ...rest } = read(at);
    /** `in`: whole days from today, below 0 for the past. */
    return { ...rest, in: Math.round((day - read(now).day) / 86_400_000) };
  };
}
