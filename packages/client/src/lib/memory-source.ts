import type { TFunction } from "i18next";
import type { Memory } from "../api/types";
import { formatShortDate } from "./format";

/** Where a memory came from, in the app's language ("Escrito por Walter em #eng · 12 out"); else the server's text. */
export function memorySource(t: TFunction, language: string, m: Memory) {
  const o = m.origin;
  if (!o) return m.source;
  const tt = t as unknown as (key: string, options: Record<string, string>) => string;
  const how = tt(`memory.origin.${o.by}`, {
    name: o.name ?? tt("memory.origin.someone", { defaultValue: "a person" }),
    defaultValue: "",
  });
  if (!how) return m.source;
  // A memory from a code session names the session, never its conversation's channel (ADR 0215 §19).
  const where = o.session
    ? tt("memory.origin.inSession", { title: o.session, defaultValue: "" })
    : o.channel
      ? tt("memory.origin.inChannel", { channel: o.channel, defaultValue: ` in #${o.channel}` })
      : "";
  const date = formatShortDate(language, o.at, false, "UTC");
  return `${how}${where} · ${date}`;
}
