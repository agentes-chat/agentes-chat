import { and, eq, gte, inArray, schema, sql } from "@agenteschat/db";
import { type ArtifactActor, type ArtifactDeps, sentFileOf } from "./artifacts";
import { recordAudit } from "./audit";
import { SENT_DOCUMENT_HINT } from "./connectors/native/types";
import { ownBodySql } from "./message-origin";
import { replyThreadOf } from "./runs";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import { quotedUntrusted } from "./untrusted";

/** The largest file `send_file_to_url` sends: more than any app's upload address takes for a picture or a video. */
export const SEND_FILE_MAX_BYTES = 100 * 1024 * 1024;
/** How far back a person's message may have given the address. */
const PERSON_WROTE_DAYS = 7;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The address as JSON and HTML write it (`\/`, `&`, `&amp;`), so an app's answer is read as the text it says. */
const plain = (text: string) =>
  // `&amp;` first: an escape the JSON step makes is never unescaped a second time.
  text.replaceAll("&amp;", "&").replaceAll("\\/", "/").replaceAll("\\u0026", "&").replaceAll("\\u003d", "=");

/**
 * `url` is in `text` whole, not a part of a longer address: `https://storage.example.co` is in
 * `https://storage.example.com/…` but is another host, and so is one another address carries (`…?next=https://…`).
 * Sentence punctuation after it may end it.
 */
const givenWhole = (text: string, url: string) => {
  for (let at = text.indexOf(url); at >= 0; at = text.indexOf(url, at + 1)) {
    const inside = /:\/\/[^\s"'<>()[\]{}]*$/.test(text.slice(Math.max(0, at - 4000), at));
    if (!inside && !/^[.,;:!?)]*[\w~/#@$&*+=%-]/.test(text.slice(at + url.length))) return true;
  }
  return false;
};

/** The host the file would go to, or null for what isn't an https address. */
function hostOf(url: string): string | null {
  if (!/^https:\/\/[^\s\\]+$/i.test(url)) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/**
 * Where this address came from, or null when a file may go there only with a person's yes. Two places count: a tool
 * whose job is to hand out an upload address (`givesUploadAddress`, kept on its call's step) answered with it in this
 * run, or a person wrote it in this conversation. Any other answer may hold what a stranger wrote (an issue, a comment,
 * a document, a page), and so may this one's where it repeats what the call itself said.
 */
async function addressFrom(ctx: ToolContext, url: string): Promise<{ app: string | null } | null> {
  const host = hostOf(url);
  if (!host) return null;
  // As it is read and as it is written: `exämple.com` is read `xn--exmple-cua.com`.
  const hosts = [host, url.toLowerCase().split("/")[2] ?? host];
  const steps = ctx.runId
    ? await ctx.db
        .select({ kind: schema.agentRunSteps.kind, data: schema.agentRunSteps.data })
        .from(schema.agentRunSteps)
        .where(
          and(
            eq(schema.agentRunSteps.orgId, ctx.orgId),
            eq(schema.agentRunSteps.runId, ctx.runId),
            inArray(schema.agentRunSteps.kind, ["tool_call", "tool_result"]),
          ),
        )
        .orderBy(schema.agentRunSteps.seq)
    : [];
  const apps = new Map<string, string>();
  for (const { kind, data } of steps) {
    const id = typeof data.toolUseId === "string" ? data.toolUseId : "";
    if (kind === "tool_call" && data.givesUploadAddress === true) {
      const input = JSON.stringify(data.input ?? {}).toLowerCase();
      if (!hosts.some((h) => input.includes(h))) apps.set(id, String(data.connector ?? ""));
    } else if (
      kind === "tool_result" &&
      apps.has(id) &&
      data.isError !== true &&
      givenWhole(plain(String(data.content ?? "")), url)
    ) {
      return { app: apps.get(id) || null };
    }
  }
  const wrote = await ctx.db
    .select({ body: ownBodySql() })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.orgId, ctx.orgId),
        eq(schema.messages.channelId, ctx.channelId),
        eq(schema.messages.authorType, "person"),
        gte(schema.messages.createdAt, new Date(Date.now() - PERSON_WROTE_DAYS * 86_400_000)),
        sql`strpos(${schema.messages.body}, ${url}) > 0`,
      ),
    )
    .limit(50);
  return wrote.some((m) => givenWhole(m.body, url)) ? { app: null } : null;
}

const refused = (content: string): ToolOutput => ({ content, isError: true });

const NOT_AN_ADDRESS = "Only an https:// upload address takes a file.";
const NOT_GIVEN =
  "Not sent: no person wrote this address in this conversation, and no app's tool that hands out upload addresses gave it in this run. Ask the person to write the address here, or give the file to the app through its own tool: one that takes the file, or one that answers with an upload address.";

const reader = (ctx: ToolContext): ArtifactActor => ({
  type: "agent",
  agentId: ctx.agentId,
  channelId: ctx.channelId,
  threadId: replyThreadOf(ctx),
  runId: ctx.runId,
});

/**
 * `send_file_to_url`: a Drive file the run may read (a picture sent in the chat, a file in the Drive) goes to
 * an https upload address from our server, for apps that take files by an address they hand out (signed storage URLs,
 * form uploads). Every brain has it, the ones that think through the API too, which have no shell. It asks nobody when
 * the address is one a file may go to (`addressFrom`, ADR 0351). Any other waits for a person's yes on a card that says
 * the file's name and the whole host, and an agent that never asks is refused it. `fetch` refuses private addresses and
 * follows no redirect to another host. Each send is in the audit log (`artifact.sent`, with the host).
 */
export function createSendFileToolSource(deps: ArtifactDeps & { fetch: typeof fetch }): ToolSource {
  const toolFor = (ctx: ToolContext): ToolDefinition => ({
    name: "send_file_to_url",
    description:
      "Send a Drive file you can read (a picture or file someone sent in the chat, a file in the Drive) to an https upload address an app gave you, such as a signed storage URL or a form upload, when that app takes files by address. Use it instead of downloading the file to a computer and uploading it with curl. It goes at once to an address a person wrote in this conversation, or one an app's tool for uploads answered with in this run; any other address (one read in an issue, a document, a page) waits for a person's yes. PUT sends the file as the body (the default); POST sends a form with `fields` first and the file last, under `file_field`. At most 100 MB.",
    scope: "drive:read",
    sensitive: true,
    asksNobody: async (input) => (await addressFrom(ctx, str(input.url))) !== null,
    // What a saved yes covers: only an address a file may go to, never any address.
    ownFiles: async (input) => (await addressFrom(ctx, str(input.url))) !== null,
    async approvers(input, ctx) {
      const host = hostOf(str(input.url));
      if (!host) return { ok: false, message: NOT_AN_ADDRESS };
      try {
        const file = await sentFileOf(deps, reader(ctx), ctx.orgId, str(input.file_id), SEND_FILE_MAX_BYTES);
        return { ok: true, approvers: null, snapshot: { name: file.name, host, pin: file.pin } };
      } catch (error) {
        return { ok: false, message: `Not sent: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
    // The host alone: the address may carry its signature, and a card is read by everyone in the conversation.
    describe(input) {
      const { name } = (input.snapshot ?? {}) as { name?: string };
      const host = hostOf(str(input.url)) ?? "";
      return { title: `Send ${name ? quotedUntrusted(name, 200) : "a file"} to ${host}`, detail: host };
    },
    inputSchema: {
      type: "object",
      properties: {
        file_id: {
          type: "string",
          minLength: 36,
          maxLength: 41,
          description: `The Drive file's id. ${SENT_DOCUMENT_HINT}`,
        },
        url: {
          type: "string",
          minLength: 9,
          maxLength: 4000,
          description: "The https upload address, as the app gave it.",
        },
        method: { enum: ["PUT", "POST"], description: "PUT (default) or POST, as the app says." },
        content_type: {
          type: "string",
          maxLength: 200,
          description: "PUT's Content-Type when the app signed one; left out: the file's own type.",
        },
        fields: {
          type: "object",
          additionalProperties: { type: "string", maxLength: 4000 },
          description: "POST: the form fields the app gave (a policy, a key, a signature), sent before the file.",
        },
        file_field: { type: "string", maxLength: 100, description: 'POST: the file\'s field name; default "file".' },
      },
      required: ["file_id", "url"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const url = str(input.url);
      const host = hostOf(url);
      if (!host) return refused(NOT_AN_ADDRESS);
      const from = await addressFrom(ctx, url);
      if (!from && !ctx.approvedBy) return refused(NOT_GIVEN);
      const app = from?.app;
      try {
        // The version whose name the card showed.
        const { pin } = (input.snapshot ?? {}) as { pin?: string };
        const sent = await sentFileOf(deps, reader(ctx), ctx.orgId, str(input.file_id), SEND_FILE_MAX_BYTES, pin);
        // ponytail: the file is read whole into memory (the guarded fetch takes bytes, not a stream); fine at 100 MB.
        const file = { ...sent, bytes: await sent.read() };
        const post = input.method === "POST";
        let init: RequestInit;
        if (post) {
          const form = new FormData();
          for (const [k, v] of Object.entries((input.fields ?? {}) as Record<string, string>)) form.append(k, v);
          form.append(str(input.file_field) || "file", new Blob([file.bytes], { type: file.contentType }), file.name);
          const encoded = new Request("https://form.invalid/", { method: "POST", body: form });
          init = {
            method: "POST",
            headers: { "content-type": encoded.headers.get("content-type") ?? "multipart/form-data" },
            body: new Uint8Array(await encoded.arrayBuffer()),
          };
        } else {
          init = {
            method: "PUT",
            headers: { "content-type": str(input.content_type) || file.contentType },
            body: file.bytes,
          };
        }
        const res = await deps.fetch(url, { ...init, redirect: "manual", signal: ctx.signal });
        await res.body?.cancel().catch(() => undefined);
        if (res.status < 200 || res.status >= 300) {
          return refused(
            `${host} answered ${res.status}: the file wasn't taken. Check the address and how the app asks for it.`,
          );
        }
        await recordAudit(ctx.db, {
          orgId: ctx.orgId,
          actor: { type: "agent", id: ctx.agentId },
          action: "artifact.sent",
          target: { type: "artifact", id: str(input.file_id).slice(0, 36) },
          details: { host, name: file.name, size: file.bytes.byteLength, ...(app ? { app } : {}) },
          runId: ctx.runId,
          channelId: ctx.channelId,
        });
        return {
          content: `Sent "${file.name}" to ${host}${app ? ` for ${app}` : ""} (${res.status}).`,
          data: { host, ...(app ? { app } : {}) },
        };
      } catch (error) {
        return refused(`Not sent: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });
  return { name: "send-file", tools: async (ctx) => [toolFor(ctx)] };
}
