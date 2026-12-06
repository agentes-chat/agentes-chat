import type { ConnectionSecret } from "../connections";
import { json, NativeError, type NativeService, type NativeTool, pageSize, str } from "./types";

/**
 * Zendesk (ADR 0170, addendum 2026-12-04): a Zendesk account's tickets through its REST API (`/api/v2`), signed in
 * with OAuth at the account's own address (`https://{subdomain}.zendesk.com`). Zendesk lets in only OAuth clients
 * registered with it: a global one this server has (`CONNECTOR_ZENDESK_CLIENT_ID`), or, without it, the workspace's
 * own client, which an admin of that Zendesk creates there (a local client works on its own account only). Each
 * person signs in as themselves, an agent of Zendesk included: what they may do there bounds what the agent does.
 */

/** A Zendesk account's address: its own subdomain of zendesk.com, nothing else (a custom domain has no API). */
const ADDRESS = /^https:\/\/([a-z0-9][a-z0-9-]{0,62})\.zendesk\.com$/;

/** The account's address, normalized (`https://acme.zendesk.com`), or null when it isn't a Zendesk one. */
export function zendeskAddress(typed: string): string | null {
  let url: URL;
  try {
    url = new URL(typed.trim().includes("://") ? typed.trim() : `https://${typed.trim()}`);
  } catch {
    return null;
  }
  if (url.username || url.password || url.port || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  const origin = `${url.protocol}//${url.hostname.toLowerCase()}`;
  return ADDRESS.test(origin) ? origin : null;
}

export const ZENDESK_AUTHORIZE_PATH = "/oauth/authorizations/new";
export const ZENDESK_TOKEN_PATH = "/oauth/tokens";

const tokenOf = (secret: ConnectionSecret) => {
  const token = secret.accessToken;
  if (!token) throw new NativeError("connector.needs_reconnect", "The Zendesk sign-in is missing: reconnect Zendesk.");
  return token;
};

const baseOf = (serverUrl: string | undefined) => {
  const base = zendeskAddress(serverUrl ?? "");
  if (!base)
    throw new NativeError("connector.needs_reconnect", "This Zendesk connection has no address: reconnect it.");
  return base;
};

/** One call to the account's API. `writes`: a timeout may have happened on Zendesk's side. */
export async function zendeskCall<T = Record<string, unknown>>(
  http: typeof fetch,
  serverUrl: string | undefined,
  secret: ConnectionSecret,
  path: string,
  init: { method?: "GET" | "POST" | "PUT" | "DELETE"; query?: Record<string, unknown>; body?: unknown } = {},
): Promise<T> {
  const url = new URL(`${baseOf(serverUrl)}/api/v2${path}`);
  for (const [k, v] of Object.entries(init.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const writes = init.method !== undefined && init.method !== "GET";
  let res: Response;
  try {
    res = await http(url, {
      method: init.method ?? "GET",
      // The token goes to the account's address alone, never where an answer points.
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        authorization: `Bearer ${tokenOf(secret)}`,
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    throw writes
      ? new NativeError(
          "connector.unknown_result",
          "Zendesk didn't answer in time: it may have happened. Read the ticket (get_ticket) before writing again.",
        )
      : new NativeError("connector.failed", "Zendesk didn't answer. Try again in a minute.");
  }
  if (res.ok) return (res.status === 204 ? {} : await res.json().catch(() => ({}))) as T;
  const answer = (await res.json().catch(() => ({}))) as {
    error?: string | { title?: string; message?: string };
    description?: string;
    details?: Record<string, { description?: string }[]>;
  };
  const detail = Object.values(answer.details ?? {})
    .flat()
    .map((d) => d.description)
    .filter(Boolean)
    .join(" ");
  const error = typeof answer.error === "string" ? answer.error : (answer.error?.message ?? answer.error?.title);
  const said = (detail || answer.description || error || `HTTP ${res.status}`).slice(0, 300);
  if (res.status === 401) {
    throw new NativeError(
      "connector.needs_reconnect",
      "Zendesk refused the sign-in (revoked or expired?): reconnect Zendesk.",
    );
  }
  if (res.status === 403) {
    throw new NativeError(
      "connector.refused",
      `Zendesk refused it: "${said}". The person who signed in may not do that there.${writes ? " Nothing was written." : ""}`,
    );
  }
  if (res.status === 404) throw new NativeError("connector.refused", `Zendesk has no such thing here: "${said}"`);
  if (res.status === 429) {
    const retry = Number(res.headers.get("retry-after"));
    const at = new Date(Date.now() + (Number.isFinite(retry) && retry > 0 ? retry : 60) * 1000);
    throw new NativeError(
      "connector.rate_limited",
      `Zendesk takes no more calls until ${at.toISOString().slice(11, 19)} UTC. Nothing was ${writes ? "written" : "read"}.`,
      at,
    );
  }
  if (res.status >= 500) throw new NativeError("connector.failed", "Zendesk is busy right now. Try again in a minute.");
  throw new NativeError("connector.refused", `Zendesk refused it: "${said}"`);
}

interface ZUser {
  id: number;
  name?: string;
  email?: string;
  role?: string;
  organization_id?: number | null;
  phone?: string | null;
  time_zone?: string;
  locale?: string;
  tags?: string[];
  suspended?: boolean;
  created_at?: string;
}
interface ZTicket {
  id: number;
  subject?: string;
  description?: string;
  status?: string;
  priority?: string | null;
  type?: string | null;
  requester_id?: number;
  submitter_id?: number;
  assignee_id?: number | null;
  group_id?: number | null;
  organization_id?: number | null;
  tags?: string[];
  via?: { channel?: string };
  created_at?: string;
  updated_at?: string;
  due_at?: string | null;
  custom_fields?: { id: number; value: unknown }[];
}
interface ZComment {
  id: number;
  author_id?: number;
  plain_body?: string;
  body?: string;
  public?: boolean;
  created_at?: string;
  attachments?: { file_name?: string; content_type?: string; size?: number }[];
}
interface ZOrganization {
  id: number;
  name?: string;
  domain_names?: string[];
  details?: string | null;
  notes?: string | null;
  tags?: string[];
  created_at?: string;
}

/** A ticket as the agent reads it: what it says and where it stands, without Zendesk's whole record. */
const ticketView = (t: ZTicket) => ({
  id: t.id,
  subject: t.subject,
  status: t.status,
  priority: t.priority ?? null,
  type: t.type ?? null,
  requester_id: t.requester_id,
  assignee_id: t.assignee_id ?? null,
  group_id: t.group_id ?? null,
  organization_id: t.organization_id ?? null,
  tags: t.tags ?? [],
  channel: t.via?.channel,
  created_at: t.created_at,
  updated_at: t.updated_at,
  ...(t.due_at ? { due_at: t.due_at } : {}),
  ...(t.description ? { description: t.description.slice(0, 4000) } : {}),
  ...(t.custom_fields?.some((f) => f.value !== null && f.value !== "")
    ? { custom_fields: t.custom_fields.filter((f) => f.value !== null && f.value !== "") }
    : {}),
});

const userView = (u: ZUser) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  organization_id: u.organization_id ?? null,
  ...(u.phone ? { phone: u.phone } : {}),
  ...(u.time_zone ? { time_zone: u.time_zone } : {}),
  ...(u.locale ? { locale: u.locale } : {}),
  ...(u.tags?.length ? { tags: u.tags } : {}),
  ...(u.suspended ? { suspended: true } : {}),
});

const orgView = (o: ZOrganization) => ({
  id: o.id,
  name: o.name,
  domain_names: o.domain_names ?? [],
  ...(o.details ? { details: o.details } : {}),
  ...(o.notes ? { notes: o.notes } : {}),
  ...(o.tags?.length ? { tags: o.tags } : {}),
});

/** A Zendesk id: digits only, so nothing typed reaches another path. */
const idOf = (v: unknown, what: string) => {
  const id = typeof v === "number" ? String(Math.trunc(v)) : str(v).trim();
  if (!/^\d{1,20}$/.test(id))
    throw new NativeError("connector.refused", `That isn't a Zendesk ${what} id: ${String(v)}`);
  return id;
};

const ticketId = { type: "integer", minimum: 1, description: "The ticket's number (#123 is 123)." } as const;
const STATUSES = ["new", "open", "pending", "hold", "solved"];
const PRIORITIES = ["low", "normal", "high", "urgent"];
const tagList = { type: "array", items: { type: "string", maxLength: 80 }, maxItems: 20 } as const;
const COMMENT_MAX = 20_000;

const tools: Record<string, NativeTool> = {
  search_zendesk: {
    description:
      "Search the account with Zendesk's search words: tickets (`type:ticket status:open`, `requester:ana@acme.com`, `tags:refund`, `created>2026-11-01`), people (`type:user`) or organizations (`type:organization`). Plain words search everything. Newest first.",
    input: {
      properties: {
        query: { type: "string", minLength: 1, maxLength: 500 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        page: { type: "integer", minimum: 1, maximum: 10 },
      },
      required: ["query"],
    },
    external: true,
    async run(input, call) {
      const found = await zendeskCall<{
        results?: (Record<string, unknown> & { result_type?: string })[];
        count?: number;
      }>(call.http, call.connection.serverUrl, call.secret, "/search.json", {
        query: {
          query: str(input.query),
          per_page: pageSize(input.limit),
          page: input.page,
          sort_by: "updated_at",
          sort_order: "desc",
        },
      });
      const results = (found.results ?? []).map((r) =>
        r.result_type === "ticket"
          ? { result_type: "ticket", ...ticketView(r as unknown as ZTicket) }
          : r.result_type === "user"
            ? { result_type: "user", ...userView(r as unknown as ZUser) }
            : r.result_type === "organization"
              ? { result_type: "organization", ...orgView(r as unknown as ZOrganization) }
              : { result_type: r.result_type, id: r.id, title: r.title ?? r.name },
      );
      return json({ count: found.count ?? results.length, results });
    },
  },
  get_ticket: {
    description: "One ticket by its number: subject, status, priority, requester, assignee, tags and first message.",
    input: { properties: { id: ticketId }, required: ["id"] },
    external: true,
    async run(input, call) {
      const got = await zendeskCall<{ ticket: ZTicket }>(
        call.http,
        call.connection.serverUrl,
        call.secret,
        `/tickets/${idOf(input.id, "ticket")}.json`,
      );
      return json(ticketView(got.ticket));
    },
  },
  get_ticket_comments: {
    description:
      "A ticket's conversation, newest first: public replies and internal notes (`public: false`), with who wrote each.",
    input: {
      properties: { id: ticketId, limit: { type: "integer", minimum: 1, maximum: 50 } },
      required: ["id"],
    },
    external: true,
    async run(input, call) {
      const got = await zendeskCall<{ comments?: ZComment[]; users?: ZUser[] }>(
        call.http,
        call.connection.serverUrl,
        call.secret,
        `/tickets/${idOf(input.id, "ticket")}/comments.json`,
        { query: { sort_order: "desc", per_page: pageSize(input.limit), include: "users" } },
      );
      const names = new Map((got.users ?? []).map((u) => [u.id, u.name]));
      return json(
        (got.comments ?? []).map((c) => ({
          id: c.id,
          author_id: c.author_id,
          author: c.author_id ? names.get(c.author_id) : undefined,
          public: c.public !== false,
          created_at: c.created_at,
          body: (c.plain_body ?? c.body ?? "").slice(0, 8000),
          ...(c.attachments?.length
            ? { attachments: c.attachments.map((a) => ({ name: a.file_name, type: a.content_type, size: a.size })) }
            : {}),
        })),
      );
    },
  },
  get_user: {
    description: "A person on Zendesk (a requester or an agent) by id: name, email, role and organization.",
    input: { properties: { id: { type: "integer", minimum: 1 } }, required: ["id"] },
    external: true,
    async run(input, call) {
      const got = await zendeskCall<{ user: ZUser }>(
        call.http,
        call.connection.serverUrl,
        call.secret,
        `/users/${idOf(input.id, "user")}.json`,
      );
      return json(userView(got.user));
    },
  },
  get_organization: {
    description: "An organization on Zendesk by id: name, domains, details and notes.",
    input: { properties: { id: { type: "integer", minimum: 1 } }, required: ["id"] },
    external: true,
    async run(input, call) {
      const got = await zendeskCall<{ organization: ZOrganization }>(
        call.http,
        call.connection.serverUrl,
        call.secret,
        `/organizations/${idOf(input.id, "organization")}.json`,
      );
      return json(orgView(got.organization));
    },
  },
  create_ticket: {
    description:
      "Open a ticket. With `requester_email` it is on that person's behalf (made if Zendesk doesn't know them yet), else on the signed-in person's. The first message is public unless `public` is false: a public one is emailed to the requester.",
    input: {
      properties: {
        subject: { type: "string", minLength: 1, maxLength: 300 },
        body: { type: "string", minLength: 1, maxLength: COMMENT_MAX },
        public: { type: "boolean" },
        requester_email: { type: "string", format: "email", maxLength: 254 },
        requester_name: { type: "string", maxLength: 200 },
        priority: { type: "string", enum: PRIORITIES },
        type: { type: "string", enum: ["problem", "incident", "question", "task"] },
        tags: tagList,
      },
      required: ["subject", "body"],
    },
    async run(input, call) {
      const email = str(input.requester_email).trim();
      const made = await zendeskCall<{ ticket: ZTicket }>(
        call.http,
        call.connection.serverUrl,
        call.secret,
        "/tickets.json",
        {
          method: "POST",
          body: {
            ticket: {
              subject: str(input.subject),
              comment: { body: str(input.body), public: input.public !== false },
              ...(email
                ? { requester: { email, ...(input.requester_name ? { name: str(input.requester_name) } : {}) } }
                : {}),
              ...(input.priority ? { priority: str(input.priority) } : {}),
              ...(input.type ? { type: str(input.type) } : {}),
              ...(Array.isArray(input.tags) ? { tags: input.tags.map(String) } : {}),
            },
          },
        },
      );
      return json(ticketView(made.ticket));
    },
  },
  update_ticket: {
    description:
      "Change a ticket: status, priority, type, assignee, group, or tags added and removed. Write to it with add_internal_note or reply_to_requester.",
    input: {
      properties: {
        id: ticketId,
        status: { type: "string", enum: STATUSES },
        priority: { type: "string", enum: PRIORITIES },
        type: { type: "string", enum: ["problem", "incident", "question", "task"] },
        assignee_id: { type: "integer", minimum: 1 },
        group_id: { type: "integer", minimum: 1 },
        add_tags: tagList,
        remove_tags: tagList,
      },
      required: ["id"],
    },
    async run(input, call) {
      const ticket: Record<string, unknown> = {};
      for (const k of ["status", "priority", "type"] as const) if (input[k]) ticket[k] = str(input[k]);
      if (input.assignee_id) ticket.assignee_id = Number(idOf(input.assignee_id, "user"));
      if (input.group_id) ticket.group_id = Number(idOf(input.group_id, "group"));
      if (Array.isArray(input.add_tags) && input.add_tags.length) ticket.additional_tags = input.add_tags.map(String);
      if (Array.isArray(input.remove_tags) && input.remove_tags.length)
        ticket.remove_tags = input.remove_tags.map(String);
      if (Object.keys(ticket).length === 0) {
        throw new NativeError(
          "connector.refused",
          "Nothing to change: give a status, priority, type, assignee, group or tags.",
        );
      }
      const done = await zendeskCall<{ ticket: ZTicket }>(
        call.http,
        call.connection.serverUrl,
        call.secret,
        `/tickets/${idOf(input.id, "ticket")}.json`,
        { method: "PUT", body: { ticket } },
      );
      return json(ticketView(done.ticket));
    },
  },
  add_internal_note: {
    description: "An internal note on a ticket: only Zendesk agents see it, the requester is never told.",
    input: {
      properties: { id: ticketId, body: { type: "string", minLength: 1, maxLength: COMMENT_MAX } },
      required: ["id", "body"],
    },
    async run(input, call) {
      const done = await zendeskCall<{ ticket: ZTicket }>(
        call.http,
        call.connection.serverUrl,
        call.secret,
        `/tickets/${idOf(input.id, "ticket")}.json`,
        { method: "PUT", body: { ticket: { comment: { body: str(input.body), public: false } } } },
      );
      return json({ ok: true, ticket: ticketView(done.ticket) });
    },
  },
  reply_to_requester: {
    description:
      "A public reply on a ticket: Zendesk emails it to the requester (and whoever is copied) at once. Optionally sets the status with it (`pending` to wait for them, `solved`).",
    input: {
      properties: {
        id: ticketId,
        body: { type: "string", minLength: 1, maxLength: COMMENT_MAX },
        status: { type: "string", enum: STATUSES },
      },
      required: ["id", "body"],
    },
    async run(input, call) {
      const done = await zendeskCall<{ ticket: ZTicket }>(
        call.http,
        call.connection.serverUrl,
        call.secret,
        `/tickets/${idOf(input.id, "ticket")}.json`,
        {
          method: "PUT",
          body: {
            ticket: {
              comment: { body: str(input.body), public: true },
              ...(input.status ? { status: str(input.status) } : {}),
            },
          },
        },
      );
      return json({ ok: true, ticket: ticketView(done.ticket) });
    },
  },
};

export const zendesk: NativeService = {
  tools,
  address: zendeskAddress,
  async account(secret, http, serverUrl) {
    const me = await zendeskCall<{ user: ZUser }>(http, serverUrl, secret, "/users/me.json");
    if (!me.user?.id) throw new NativeError("connector.refused", "Zendesk didn't say who signed in.");
    const host = new URL(baseOf(serverUrl)).hostname;
    return { label: `${me.user.name ?? me.user.email ?? me.user.id} (${host})`, id: `${host}:${me.user.id}` };
  },
  async revoke(secret, http, _app, serverUrl) {
    await zendeskCall(http, serverUrl, secret, "/oauth/tokens/current.json", { method: "DELETE" }).catch(() => {});
  },
};
