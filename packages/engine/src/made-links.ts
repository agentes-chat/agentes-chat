import { isIP } from "node:net";
import { domainToUnicode } from "node:url";
import { decodeEntities, normalizeUrl, TextPrints, urlsIn } from "@agenteschat/adapters";
import { and, asc, eq, lt, schema } from "@agenteschat/db";
import { isJsonObject, stringsIn } from "./format";
import type { ToolContext } from "./tools/types";
import { tagsAsSpaces, WEB_FETCH_TOOL } from "./web-tools";

const { agentRunSteps } = schema;
const PRINT_BYTES = 4 * 1024 * 1024;

/** Its letters and digits alone: what is left of a text whichever way a service writes it into a link. */
const bare = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

const decodePercents = (text: string) =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (coded) => {
    try {
      return decodeURIComponent(coded);
    } catch {
      return coded;
    }
  });

/** What a service may read in a text: an address or HTML decoded, JSON unescaped, tags dropped. */
function readings(text: string): string[] {
  const unescaped = text.replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)));
  const decoded = decodeEntities(decodePercents(unescaped));
  return [...new Set([text, decoded, tagsAsSpaces(decoded)].map(bare))];
}

/**
 * What a call wrote somewhere. Not the address it only asked to open: the outbound check let that one through or
 * refused it, and nobody got it to send it back.
 */
function writtenIn(tool: string, input: unknown): string[] {
  if (tool === WEB_FETCH_TOOL || tool === "browser_open" || tool === "browser_tabs") return [];
  if (tool !== "browser_do" || !isJsonObject(input) || !Array.isArray(input.steps)) return stringsIn(input);
  return input.steps.flatMap((step) =>
    stringsIn(isJsonObject(step) && step.do === "open" ? { ...step, url: null } : step),
  );
}

/**
 * Whether the agent made a link that came by email (ADR 0117): its run had written the link's site and what the link
 * carries before that email, in whatever fields and form, so a service may only be sending it back. `before`: the
 * step that showed the email. `sentTo`: the addresses it came to, which whoever writes to them knows.
 */
export async function madeByAgent(
  ctx: Pick<ToolContext, "db" | "orgId" | "runId">,
  url: string,
  { before, sentTo }: { before: number; sentTo: string[] },
): Promise<boolean> {
  const calls = await ctx.db
    .select({ data: agentRunSteps.data })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, ctx.orgId),
        eq(agentRunSteps.runId, ctx.runId),
        eq(agentRunSteps.kind, "tool_call"),
        lt(agentRunSteps.seq, before),
      ),
    )
    .orderBy(asc(agentRunSteps.seq));
  // A call's fields together: many tools take an address and what it carries apart.
  const wrote = calls.flatMap(({ data }) => readings(writtenIn(String(data.name ?? ""), data.input).join(" ")));
  const prints = new TextPrints(PRINT_BYTES);
  for (const text of wrote) prints.add(text);

  const named = (host: string) => {
    if (isIP(host.replace(/^\[|\]$/g, ""))) return true;
    const site = host.split(".").filter(Boolean).slice(-2).join(".");
    const names = [bare(site), bare(domainToUnicode(site))];
    return wrote.some((text) => names.some((name) => text.includes(name)));
  };
  const copied = (carried: string) =>
    sentTo
      .filter(Boolean)
      .reduce((parts, own) => parts.flatMap((part) => part.split(own.toLowerCase())), [carried.toLowerCase()])
      .some((part) => prints.copiedIn(bare(part)));
  /** Its own site, or that of a link it carries, as a service's link that counts clicks does. */
  const made = (address: string): boolean => {
    const u = new URL(address);
    const values = [...u.searchParams.values(), decodePercents(u.hash.slice(1))];
    return (
      (named(u.hostname) && copied(values.join(" "))) ||
      values.some((value) => (normalizeUrl(value) ? [value] : urlsIn(value)).some(made))
    );
  };
  return made(url);
}
