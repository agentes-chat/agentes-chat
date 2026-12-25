/**
 * A live file's screen on its own server (ADR 0196): a made-up document, spreadsheet, deck or canvas the phone opens over
 * a socket, who else is in it, and what they change. A file that imports it follows `render.tsx`'s rules.
 */
import { afterEach } from "bun:test";
import {
  type ApiClient,
  type ArtifactDetail,
  closeAllLiveRooms,
  LIVE_SOCKET_PATH,
  type LiveKind,
} from "@agenteschat/client";
import type { FakeLiveServer } from "@agenteschat/client/live/testing";
import type { LiveMode, PeerState, PeerUser } from "@agenteschat/live";
import type { ReactNode } from "react";
import type * as Y from "yjs";
import { act } from "../../../packages/ui/node_modules/@testing-library/react";
import { fakeLiveOf } from "../../web/test/fake-api";
import { FakeSocket } from "../../web/test/fake-socket";
import { type FakeState, leave, ORG_ID, settle, show } from "./render";

const { SheetHostProvider } = await import("../src/features/shared/SheetHost");
const { RealtimeProvider } = await import("../src/providers/realtime");

/** The live server the phone's sockets reach now; the app's other sockets open on nobody. */
let server: FakeLiveServer | undefined;
globalThis.WebSocket = function PhoneSocket(url: string) {
  return server && url.includes(LIVE_SOCKET_PATH) ? server.socketFactory()(url) : new FakeSocket(url);
} as never;
afterEach(() => {
  leave();
  closeAllLiveRooms();
});

let made = 0;
/** Waits past what the app holds back so a burst of changes draws once: the peers' news, a frame. */
export async function caughtUp(ms = 160) {
  await act(() => new Promise((r) => setTimeout(r, ms)));
  await settle();
}

/**
 * A live file of `kind` open on the phone: `ui` draws it from its id. `init` fills it, `mode` is what this person may
 * do in it, `file` what the Drive knows of it.
 */
export async function openLive(
  kind: LiveKind,
  ui: (id: string) => ReactNode,
  {
    init,
    mode = "edit",
    file = {},
    state,
    server: answers,
    ...options
  }: {
    init?: (doc: Y.Doc) => void;
    mode?: LiveMode;
    file?: Partial<ArtifactDetail>;
    state?: FakeState;
    server?: (api: ApiClient) => void;
    params?: Record<string, string>;
    width?: number;
    height?: number;
  } = {},
) {
  const id = `${kind}-${++made}`;
  const ana = { type: "person" as const, id: "u-joao" };
  const drawn = await show(
    <RealtimeProvider>
      <SheetHostProvider>{ui(id)}</SheetHostProvider>
    </RealtimeProvider>,
    {
      ...options,
      ...(state ? { state } : {}),
      server: (api) => {
        server = fakeLiveOf.get(api)?.server;
        server?.addFile(id, { kind, mode, ...(init ? { init } : {}) });
        api.artifacts.get = async () =>
          ({
            id,
            kind,
            title: "December menu",
            version: 1,
            channelId: null,
            createdBy: ana,
            updatedBy: ana,
            createdAt: "2026-10-12T13:00:00.000Z",
            updatedAt: "2026-10-12T13:00:00.000Z",
            canEdit: mode === "edit",
            myAccess: mode,
            content: { kind },
            conversation: null,
            ...file,
          }) as never;
        answers?.(api);
      },
    },
  );
  if (!server) throw new Error("no live server");
  const at = server;
  await caughtUp();
  const clients = new Map<string, number>();
  return {
    ...drawn,
    id,
    org: ORG_ID,
    server: at,
    /** The file as the server holds it. */
    doc: () => at.file(id).doc,
    /** Someone else in the file, doing this; null: they left. */
    async here(user: PeerUser, state: Omit<PeerState, "user"> | null) {
      const who = `${user.kind}:${user.id}`;
      const client = clients.get(who) ?? 1000 + clients.size;
      clients.set(who, client);
      at.setPeer(id, client, state && { user, ...state });
      await caughtUp();
    },
  };
}
