/**
 * An app with one signed-in account for each store it looks after (ADR 0408 §1, §6), for the tests of a collection whose
 * accounts sign in at their service. The service is a server on this computer: somebody signs in there as a store, and every
 * token and refresh token names the store it is of, so nothing passes for another's.
 */
import { request as httpRequest } from "node:http";
import {
  type AccountLends,
  appAccountOfKey,
  arriveAppSignIn,
  finishAppSignIn,
  listAppAccounts,
  saveSignInClient,
  startAppSignIn,
} from "../src/index";
import type { executionsSandbox, Outside } from "./executions-app";
import { heldApp } from "./held-app";

export const PUBLIC_URL = "https://chat.example.com";
const LOGIN = "https://login.stores.example.com";
export const API = "https://api.stores.example.com";

/** `scope`: of the account it has for each store. `ways` goes in its sign-in. */
export const storesApp = ({ scope = "app", ways = "" }: { scope?: "app" | "person"; ways?: string } = {}) => `
import { account, defineApp, mutation, oauth2, query, z } from "@agenteschat/app";
type Any = any;
const Which = z.object({ key: z.string(), person: z.string().optional() });
const whose = (person?: string) => person === undefined ? undefined : { person };
export default defineApp({ name: "Stores", description: "Looks after stores", language: "en",
  accounts: {
    store: account({ scope: "${scope}", many: true, hosts: ["api.stores.example.com"],
      auth: oauth2({ authorizationUrl: "${LOGIN}/authorize", tokenUrl: "${LOGIN}/token", scopes: ["orders"], ${ways} }),
      check: async (ctx: Any, key: string) => {
        const { token } = await ctx.accounts.store.get(key);
        const answer = await fetch("${API}/me", { headers: { authorization: "Bearer " + token } });
        if (!answer.ok) throw new Error(await answer.text());
        return { as: (await answer.json()).name };
      },
      onChange: async (ctx: Any, { key, person, state }: Any) => {
        await ctx.sql.exec("insert into heard (what) values ($1)", [key, person, state].filter(Boolean).join(" "));
      },
    }),
  },
  tools: {
    heard: query({ description: "What it heard", input: z.object({}) }, async (ctx: Any) =>
      (await ctx.sql.exec("select what from heard order by id")).rows.map(({ what }: Any) => what)),
    list: query({ description: "Its stores", input: z.object({ person: z.string().optional() }) },
      (ctx: Any, { person }) => ctx.accounts.store.list(whose(person))),
    orders: mutation({ description: "The orders of one", input: Which }, async (ctx: Any, { key, person }) => {
      const { token } = await ctx.accounts.store.get(key, whose(person));
      const answer = await fetch("${API}/orders", { headers: { authorization: "Bearer " + token } });
      return { status: answer.status, text: await answer.text() };
    }),
    drop: mutation({ description: "Drops one", input: Which }, (ctx: Any, { key, person }) => ctx.accounts.store.remove(key, whose(person))),
    dead: mutation({ description: "Says one is over", input: Which }, (ctx: Any, { key, person }) =>
      ctx.accounts.store.needsReconnect(key, "The store closed", whose(person))),
  },
});
`;
export const STORES_TABLES = {
  "migrations/0001_heard.sql":
    "create table heard (id bigint generated always as identity primary key, what text not null);",
};

export interface TokenAsked {
  store: string;
  grant: string;
  refresh: string | null;
}
/** The service. A code is the name of the store that somebody signed in as there. */
export function storesService() {
  const asked: TokenAsked[] = [];
  const shown: string[] = [];
  let [given, running, most, lasts] = [0, 0, 0, 3600];
  let answers: (one: TokenAsked) => Response | null | Promise<Response | null> = () => null;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/token") {
        const form = new URLSearchParams(await req.text());
        const refresh = form.get("refresh_token");
        const store = refresh ? (refresh.split(".")[1] ?? "") : (form.get("code") ?? "");
        const one = { store, grant: form.get("grant_type") ?? "", refresh };
        asked.push(one);
        most = Math.max(most, ++running);
        const other = await Promise.resolve(answers(one)).finally(() => running--);
        const n = ++given;
        return (
          other ??
          Response.json({
            ...{ access_token: `access.${store}.${n}`, token_type: "Bearer", expires_in: lasts },
            refresh_token: `refresh.${store}.${n}`,
          })
        );
      }
      const token = (req.headers.get("authorization") ?? "").replace("Bearer ", "");
      shown.push(token);
      const store = token.split(".")[1];
      if (!store) return new Response("nobody", { status: 401 });
      return pathname === "/me"
        ? Response.json({ name: `The ${store} store` })
        : new Response(`${pathname.slice(1)} of ${store}`);
    },
  });
  return {
    /** What was asked at its token address, and the tokens it was shown elsewhere. */
    asked,
    shown,
    /** The most it was asked at once at its token address. */
    most: () => most,
    lasts: (seconds: number) => {
      lasts = seconds;
    },
    /** What its token address answers. Null: a new token, as always. */
    answers: (as: typeof answers) => {
      answers = as;
    },
    outside: {
      request: ((options: Record<string, unknown>, onAnswer: (res: unknown) => void) => {
        const { method, path, headers, hostname } = options;
        const to = { hostname: "127.0.0.1", port: server.port, method, path, agent: false };
        return httpRequest({ ...to, headers: { host: hostname, ...(headers as object) } } as never, onAnswer);
      }) as unknown as Outside["request"],
      resolve: async () => [{ address: "93.184.216.34", family: 4 as const }],
    } satisfies Outside,
    stop: () => server.stop(true),
  };
}
export type StoresService = ReturnType<typeof storesService>;

/** The app, live, at a service that knows the workspace. `account`: what the app calls the ones it has. */
export async function openStores(
  sandbox: ReturnType<typeof executionsSandbox>,
  service: StoresService,
  index = storesApp(),
  { account = "store", tables = STORES_TABLES }: { account?: string; tables?: Record<string, string> } = {},
) {
  const h = await heldApp(sandbox, { index, ...tables }, service);
  const { db } = h.f;
  const deps = { ...h.deps, publicUrl: PUBLIC_URL, wire: h.wire, pubsub: h.f.pubsub };
  const as = (userId: string) => ({ ...h.asking, userId });
  const [its] = await listAppAccounts(db, h.asking, PUBLIC_URL);
  const client = its?.signIn?.paste?.workspace.id as string;
  const pasted = { clientId: "client-1", secret: "a secret of the client's", of: { app: h.app.id, account } };
  await saveSignInClient(deps, { orgId: h.app.orgId, userId: h.f.owner.id, id: client }, pasted);
  /** Somebody goes to the service for one of them. What comes back: `state`, with a code that says which store it was. */
  async function leave(key: string, userId = h.f.owner.id, lends?: AccountLends, over?: string | null) {
    const seen = over === undefined ? null : over;
    const { url } = await startAppSignIn(deps, as(userId), account, { key, over: seen, returnTo: "/here", lends });
    return new URL(url).searchParams.get("state") as string;
  }
  async function comeBack(state: string, store: string, userId = h.f.owner.id) {
    const code = store;
    await arriveAppSignIn(deps, client, { state, code });
    return finishAppSignIn(deps, { userId }, { state, code });
  }
  return {
    ...h,
    ...{ deps, as, client, leave, comeBack },
    signIn: async (key: string, userId = h.f.owner.id, lends?: AccountLends) => {
      const over = await appAccountOfKey(db, as(userId), account, key, lends !== undefined).then(
        ({ form }) => form?.over ?? null,
        () => null,
      );
      return comeBack(await leave(key, userId, lends, over), key, userId);
    },
  };
}
export type StoresApp = Awaited<ReturnType<typeof openStores>>;
