import type { ToolOutput } from "../../tools/types";
import type { ConnectionSecret } from "../connections";
import { json, NativeError, type NativeService, type NativeTool, pageSize, str } from "./types";

/**
 * Zeplin (ADR 0170): a workspace's designs through Zeplin's REST API (api.zeplin.dev/v1), connected by a personal
 * access token (Zeplin › Profile › Developer). Zeplin has no remote MCP server, only a local one, so it is a connector
 * of our own. A screen comes as what an agent builds from: its picture, and its texts with their type and color,
 * not Zeplin's whole layer tree.
 */

const API = "https://api.zeplin.dev/v1";
/** The biggest picture handed to the model, as `MODEL_IMAGE_BYTES` (avatars.ts, not imported: no engine module here). */
const IMAGE_MAX = 3_500_000;
/** Zeplin's pictures live on its CDNs: nothing else is fetched from an answer's URL. */
const IMAGE_HOSTS = /^https:\/\/([a-z0-9-]+\.)*zeplin\.(io|dev)\//;
const NOTE_COLORS = ["yellow", "orange", "peach", "green", "turquoise", "cornflower_blue", "deep_purple"];

const tokenOf = (secret: ConnectionSecret) => {
  const token = secret.apiKey;
  if (!token) throw new NativeError("connector.needs_reconnect", "The Zeplin token is missing: reconnect Zeplin.");
  return token;
};

/** One call to Zeplin's API. `writes`: a timeout may have happened on Zeplin's side. */
export async function zeplinCall<T = unknown>(
  http: typeof fetch,
  secret: ConnectionSecret,
  path: string,
  init: { method?: "GET" | "POST"; query?: Record<string, unknown>; body?: unknown } = {},
): Promise<T> {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(init.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const writes = init.method === "POST";
  let res: Response;
  try {
    res = await http(url, {
      method: init.method ?? "GET",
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
          "Zeplin didn't answer in time: it may have happened. Read the screen's notes (list_notes) before writing again.",
        )
      : new NativeError("connector.failed", "Zeplin didn't answer. Try again in a minute.");
  }
  if (res.ok) return (await res.json().catch(() => ({}))) as T;
  const answer = (await res.json().catch(() => ({}))) as { message?: string; detail?: string };
  const said = (answer.message ?? answer.detail ?? `HTTP ${res.status}`).slice(0, 300);
  if (res.status === 401) {
    throw new NativeError(
      "connector.needs_reconnect",
      "Zeplin refused the token (revoked or expired?): someone who manages connectors reconnects Zeplin with a new personal access token.",
    );
  }
  if (res.status === 403) {
    throw new NativeError(
      "connector.refused",
      writes
        ? `Zeplin refused it: "${said}". The token may be read-only, or its owner can't comment there. Nothing was written.`
        : `Zeplin refused it: "${said}". The token's owner isn't a member of that project or styleguide.`,
    );
  }
  if (res.status === 404) throw new NativeError("connector.refused", `Zeplin has no such thing here: "${said}"`);
  if (res.status === 429) {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const retry = Number(res.headers.get("retry-after"));
    const at = new Date(
      reset > 1_000_000_000 ? reset * 1000 : Date.now() + (Number.isFinite(retry) && retry > 0 ? retry : 60) * 1000,
    );
    throw new NativeError(
      "connector.rate_limited",
      `Zeplin takes no more from this token until ${at.toISOString().slice(11, 16)} UTC. Nothing was ${writes ? "written" : "read"}.`,
      at,
    );
  }
  if (res.status >= 500) throw new NativeError("connector.failed", "Zeplin is busy right now. Try again in a minute.");
  throw new NativeError("connector.refused", `Zeplin refused it: "${said}"`);
}

interface ZColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}
interface ZUser {
  id: string;
  username?: string;
  email?: string;
}
interface ZProject {
  id: string;
  name: string;
  description?: string;
  platform?: string;
  status?: string;
  updated?: number;
  organization?: { id: string; name: string };
  number_of_screens?: number;
  number_of_components?: number;
  linked_styleguide?: { id: string };
}
interface ZScreen {
  id: string;
  name: string;
  description?: string;
  tags?: string[];
  updated?: number;
  section?: { id: string };
  number_of_notes?: number;
  image?: { width?: number; height?: number; thumbnails?: { large?: string } };
}
interface ZTextStyle {
  range?: { location: number; length: number };
  style?: {
    font_family?: string;
    postscript_name?: string;
    font_size?: number;
    font_weight?: number;
    line_height?: number;
    letter_spacing?: number;
    text_align?: string;
    color?: ZColor;
  };
}
interface ZLayer {
  type: string;
  name?: string;
  content?: string;
  rect?: { width: number; height: number; absolute?: { x: number; y: number } };
  text_styles?: ZTextStyle[];
  component_name?: string;
  layers?: ZLayer[];
}
interface ZVersion {
  id: string;
  created?: number;
  creator?: ZUser;
  source?: string;
  width?: number;
  height?: number;
  density_scale?: number;
  background_color?: ZColor;
  image_url?: string;
  thumbnails?: { large?: string };
  links?: { destination?: { name?: string; id?: string } }[];
  layers?: ZLayer[];
}
interface ZNote {
  id: string;
  order?: string;
  status?: string;
  created?: number;
  position?: { x: number; y: number };
  creator?: ZUser;
  comments?: { id: string; content?: string; author?: ZUser; updated?: number }[];
}

const hex = (c?: ZColor) => {
  if (!c) return null;
  const h = (n: number) =>
    Math.round(Math.max(0, Math.min(255, n)))
      .toString(16)
      .padStart(2, "0");
  const a = c.a ?? 1;
  return `#${h(c.r)}${h(c.g)}${h(c.b)}${a < 1 ? h(a * 255) : ""}`.toUpperCase();
};
const when = (s?: number) => (s ? new Date(s * 1000).toISOString() : null);
const who = (u?: ZUser) => u?.username ?? null;
const id = (v: unknown, name: string) => {
  const s = str(v).trim();
  if (!/^[a-zA-Z0-9]+$/.test(s)) throw new NativeError("connector.refused", `${name} must be a Zeplin id.`);
  return s;
};

/** Each text of a version's layer tree, where it sits and how it is set: what an agent builds a screen from. */
export function screenTexts(layers: ZLayer[] = []) {
  const out: Record<string, unknown>[] = [];
  const walk = (list: ZLayer[]) => {
    for (const l of list) {
      if (l.type === "text" && l.content) {
        const s = l.text_styles?.[0]?.style;
        out.push({
          text: l.content,
          font: s?.postscript_name ?? s?.font_family ?? null,
          size: s?.font_size ?? null,
          weight: s?.font_weight ?? null,
          line_height: s?.line_height ?? null,
          color: hex(s?.color),
          ...(s?.text_align ? { align: s.text_align } : {}),
          ...(l.rect
            ? { x: l.rect.absolute?.x ?? null, y: l.rect.absolute?.y ?? null, w: l.rect.width, h: l.rect.height }
            : {}),
          ...((l.text_styles?.length ?? 0) > 1 ? { styles: l.text_styles?.length } : {}),
        });
      }
      if (l.layers) walk(l.layers);
    }
  };
  walk(layers);
  return out;
}

/** The components a screen places, by name, once each. */
const componentsOf = (layers: ZLayer[] = []) => {
  const names = new Set<string>();
  const walk = (list: ZLayer[]) => {
    for (const l of list) {
      if (l.component_name) names.add(l.component_name);
      if (l.layers) walk(l.layers);
    }
  };
  walk(layers);
  return [...names];
};

/** A PNG or JPEG by its first bytes: the model's APIs refuse a picture sent under another type. */
const pictureType = (b: Uint8Array) =>
  b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    ? "image/png"
    : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
      ? "image/jpeg"
      : null;

/** The screen's picture (Zeplin's 1024 px wide copy), or why it isn't attached. */
async function picture(http: typeof fetch, url: string | undefined): Promise<Pick<ToolOutput, "images"> | string> {
  if (!url || !IMAGE_HOSTS.test(url)) return "Zeplin gave no picture of this screen.";
  try {
    // img.zeplin.io answers with a redirect to its signed CDN copy: each hop stays on Zeplin's hosts.
    let at = url;
    let res = await http(at, { signal: AbortSignal.timeout(30_000), redirect: "manual" });
    for (let hops = 0; res.status >= 300 && res.status < 400 && hops < 3; hops++) {
      const next = res.headers.get("location");
      if (!next) break;
      at = new URL(next, at).href;
      if (!IMAGE_HOSTS.test(at)) return "Zeplin's picture of this screen didn't load.";
      res = await http(at, { signal: AbortSignal.timeout(30_000), redirect: "manual" });
    }
    if (!res.ok) return "Zeplin's picture of this screen didn't load.";
    const bytes = new Uint8Array(await res.arrayBuffer());
    const type = pictureType(bytes);
    if (!type) return "Zeplin's picture of this screen isn't a PNG or JPEG.";
    if (bytes.byteLength > IMAGE_MAX) return "Zeplin's picture of this screen is too big to be shown to you.";
    return { images: [{ mediaType: type, data: Buffer.from(bytes).toString("base64") }] };
  } catch {
    return "Zeplin's picture of this screen didn't load.";
  }
}

/** A project's or a styleguide's path: one of the two ids, never both. */
function ownerPath(input: Record<string, unknown>) {
  const project = str(input.project_id).trim();
  const styleguide = str(input.styleguide_id).trim();
  if (!!project === !!styleguide) {
    throw new NativeError("connector.refused", "Give project_id or styleguide_id, one of them.");
  }
  return project ? `/projects/${id(project, "project_id")}` : `/styleguides/${id(styleguide, "styleguide_id")}`;
}

const PAGE = {
  limit: { type: "integer", minimum: 1, maximum: 50, description: "How many (default 10)." },
  offset: { type: "integer", minimum: 0, description: "How many to skip, for the next page." },
} as const;
const PROJECT = { project_id: { type: "string", description: "The project's id (list_projects)." } } as const;
const SCREEN = { ...PROJECT, screen_id: { type: "string", description: "The screen's id (list_screens)." } } as const;
const OWNER = {
  project_id: { type: "string", description: "A project's id (list_projects)." },
  styleguide_id: { type: "string", description: "Or a styleguide's id (list_styleguides)." },
} as const;
const paging = (input: Record<string, unknown>) => ({
  limit: pageSize(input.limit),
  offset: Math.max(Math.trunc(Number(input.offset)) || 0, 0),
});

const tools: Record<string, NativeTool> = {
  list_projects: {
    description:
      "The Zeplin projects the token's owner is in: id, name, platform, organization, screen and component counts, its linked styleguide.",
    input: {
      properties: { status: { type: "string", enum: ["active", "archived"], description: "Default active." }, ...PAGE },
    },
    async run(input, call) {
      const projects = await zeplinCall<ZProject[]>(call.http, call.secret, "/projects", {
        query: { status: str(input.status) || "active", ...paging(input) },
      });
      return json(
        projects.map((p) => ({
          id: p.id,
          name: p.name,
          ...(p.description ? { description: p.description } : {}),
          platform: p.platform ?? null,
          organization: p.organization?.name ?? null,
          screens: p.number_of_screens ?? null,
          components: p.number_of_components ?? null,
          styleguide_id: p.linked_styleguide?.id ?? null,
          updated: when(p.updated),
        })),
      );
    },
  },
  list_screen_sections: {
    description: "A project's screen sections (the groups its screens are in), with each one's parent section.",
    input: { properties: { ...PROJECT, ...PAGE }, required: ["project_id"] },
    async run(input, call) {
      const sections = await zeplinCall<{ id: string; name: string; parent?: { id: string } }[]>(
        call.http,
        call.secret,
        `/projects/${id(input.project_id, "project_id")}/screen_sections`,
        { query: paging(input) },
      );
      return json(sections.map((s) => ({ id: s.id, name: s.name, parent_id: s.parent?.id ?? null })));
    },
  },
  list_screens: {
    description:
      "A project's screens, newest first, or one section's: id, name, tags, size, notes count. get_screen shows one.",
    input: {
      properties: {
        ...PROJECT,
        section_id: { type: "string", description: "Only this section's screens (list_screen_sections)." },
        ...PAGE,
      },
      required: ["project_id"],
    },
    async run(input, call) {
      const section = str(input.section_id).trim();
      const screens = await zeplinCall<ZScreen[]>(
        call.http,
        call.secret,
        `/projects/${id(input.project_id, "project_id")}/screens`,
        { query: { ...(section ? { section_id: id(section, "section_id") } : {}), ...paging(input) } },
      );
      return json(
        screens.map((s) => ({
          id: s.id,
          name: s.name,
          ...(s.description ? { description: s.description } : {}),
          ...(s.tags?.length ? { tags: s.tags } : {}),
          section_id: s.section?.id ?? null,
          width: s.image?.width ?? null,
          height: s.image?.height ?? null,
          notes: s.number_of_notes ?? 0,
          updated: when(s.updated),
        })),
      );
    },
  },
  get_screen: {
    description:
      "One screen's latest version: its picture, its size and background, every text with its font, size, weight, line height, color and place, the components it uses and the screens it links to.",
    input: {
      properties: {
        ...SCREEN,
        picture: { type: "boolean", description: "Attach the screen's picture (default true)." },
      },
      required: ["project_id", "screen_id"],
    },
    async run(input, call) {
      const path = `/projects/${id(input.project_id, "project_id")}/screens/${id(input.screen_id, "screen_id")}`;
      const [screen, version] = await Promise.all([
        zeplinCall<ZScreen>(call.http, call.secret, path),
        zeplinCall<ZVersion>(call.http, call.secret, `${path}/versions/latest`),
      ]);
      const shown = input.picture === false ? null : await picture(call.http, version.thumbnails?.large);
      const facts = {
        id: screen.id,
        name: screen.name,
        ...(screen.description ? { description: screen.description } : {}),
        ...(screen.tags?.length ? { tags: screen.tags } : {}),
        width: version.width ?? screen.image?.width ?? null,
        height: version.height ?? screen.image?.height ?? null,
        density: version.density_scale ?? null,
        background: hex(version.background_color),
        source: version.source ?? null,
        version: { id: version.id, by: who(version.creator), at: when(version.created) },
        texts: screenTexts(version.layers),
        components: componentsOf(version.layers),
        links: (version.links ?? []).flatMap((l) => (l.destination?.name ? [l.destination.name] : [])),
        ...(typeof shown === "string" ? { picture: shown } : {}),
      };
      return json(facts, shown && typeof shown !== "string" ? shown : {});
    },
  },
  list_notes: {
    description:
      "The notes people left on a screen, each with its status, where it sits (x and y from 0 to 1) and its comments.",
    external: true,
    input: { properties: { ...SCREEN, ...PAGE }, required: ["project_id", "screen_id"] },
    async run(input, call) {
      const notes = await zeplinCall<ZNote[]>(
        call.http,
        call.secret,
        `/projects/${id(input.project_id, "project_id")}/screens/${id(input.screen_id, "screen_id")}/notes`,
        { query: paging(input) },
      );
      return json(
        notes.map((n) => ({
          id: n.id,
          number: n.order ?? null,
          status: n.status ?? null,
          x: n.position?.x ?? null,
          y: n.position?.y ?? null,
          comments: (n.comments ?? []).map((c) => ({ by: who(c.author), text: c.content ?? "", at: when(c.updated) })),
        })),
      );
    },
  },
  get_design_tokens: {
    description:
      "A project's or a styleguide's design tokens: its colors, text styles and spacing, as Zeplin exports them.",
    input: { properties: OWNER },
    async run(input, call) {
      return json(await zeplinCall(call.http, call.secret, `${ownerPath(input)}/design_tokens`));
    },
  },
  list_components: {
    description: "A project's or a styleguide's components: id, name, description and section.",
    input: { properties: { ...OWNER, ...PAGE } },
    async run(input, call) {
      const components = await zeplinCall<
        { id: string; name: string; description?: string; section?: { id: string } }[]
      >(call.http, call.secret, `${ownerPath(input)}/components`, { query: paging(input) });
      return json(
        components.map((c) => ({
          id: c.id,
          name: c.name,
          ...(c.description ? { description: c.description } : {}),
          section_id: c.section?.id ?? null,
        })),
      );
    },
  },
  list_styleguides: {
    description: "The styleguides the token's owner is in: id, name, platform, organization.",
    input: { properties: PAGE },
    async run(input, call) {
      const guides = await zeplinCall<ZProject[]>(call.http, call.secret, "/styleguides", { query: paging(input) });
      return json(
        guides.map((g) => ({
          id: g.id,
          name: g.name,
          platform: g.platform ?? null,
          organization: g.organization?.name ?? null,
        })),
      );
    },
  },
  create_note: {
    description:
      "Leave a note on a screen, pinned where it is about (x and y from 0 to 1, from the top left). Everyone in the project sees it.",
    input: {
      properties: {
        ...SCREEN,
        text: { type: "string", description: "The note's first comment." },
        x: { type: "number", minimum: 0, maximum: 1 },
        y: { type: "number", minimum: 0, maximum: 1 },
        color: { type: "string", enum: NOTE_COLORS, description: "Default yellow." },
      },
      required: ["project_id", "screen_id", "text", "x", "y"],
    },
    async run(input, call) {
      const text = str(input.text).trim();
      if (!text) throw new NativeError("connector.refused", "A note needs words.");
      const at = (v: unknown) => Math.min(Math.max(Number(v) || 0, 0), 1);
      const color = NOTE_COLORS.includes(str(input.color)) ? str(input.color) : "yellow";
      const note = await zeplinCall<{ id: string }>(
        call.http,
        call.secret,
        `/projects/${id(input.project_id, "project_id")}/screens/${id(input.screen_id, "screen_id")}/notes`,
        { method: "POST", body: { content: text, position: { x: at(input.x), y: at(input.y) }, color } },
      );
      return { content: `Note left (${note.id}).`, data: { noteId: note.id } };
    },
  },
  add_comment: {
    description: "Answer a note on a screen (list_notes gives its id). Everyone in the project sees it.",
    input: {
      properties: {
        ...SCREEN,
        note_id: { type: "string", description: "The note's id (list_notes)." },
        text: { type: "string" },
      },
      required: ["project_id", "screen_id", "note_id", "text"],
    },
    async run(input, call) {
      const text = str(input.text).trim();
      if (!text) throw new NativeError("connector.refused", "A comment needs words.");
      const comment = await zeplinCall<{ id: string }>(
        call.http,
        call.secret,
        `/projects/${id(input.project_id, "project_id")}/screens/${id(input.screen_id, "screen_id")}/notes/${id(input.note_id, "note_id")}/comments`,
        { method: "POST", body: { content: text } },
      );
      return { content: `Comment added (${comment.id}).`, data: { commentId: comment.id } };
    },
  },
};

export const zeplin: NativeService = {
  tools,
  async account(secret, http) {
    const me = await zeplinCall<ZUser>(http, secret, "/users/me");
    return { label: me.username ? `@${me.username}` : me.id, id: me.id };
  },
};
