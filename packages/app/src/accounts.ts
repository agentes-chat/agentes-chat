/**
 * `ctx.accounts`: an app's accounts as the server hears of them. What `get` gives of a secret is its Stand-in, and of a
 * certificate what is public of it, with a `sign` that the server answers.
 */
import { PLATFORM_URL } from "./sql";
import type { Account, CertificateHandle, ManyAccounts, ManyPersonAccounts, OneAccount, PersonAccount } from "./types";

const ask = async (what: string, body: unknown): Promise<unknown> => {
  const response = await fetch(`${PLATFORM_URL}/accounts/${what}`, { method: "POST", body: JSON.stringify(body) });
  return response.json();
};

/** Whose own account is meant, as it goes to the server. A slip here would read as nobody named, and so as another's. */
function named(own: string, who: unknown): { person?: string } {
  if (who === undefined) return {};
  const person = (who as { person?: unknown } | null)?.person;
  if (typeof person !== "string" || !person) throw new TypeError(`${own} takes { person }, with the person's id`);
  return { person };
}
/** Which of a collection. */
function keyed(own: string, key: unknown): { key: string } {
  if (typeof key !== "string" || !key.trim()) throw new TypeError(`${own} takes the account's key first, a string`);
  return { key };
}
function signedInAs(own: string, who: unknown): { as: string } {
  const as = (who as { as?: unknown } | null | undefined)?.as;
  if (typeof as !== "string" || !as.trim())
    throw new TypeError(`${own} takes { as }, the name people know the account by`);
  return { as };
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  // As many as one call takes for its arguments.
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
}

/** Which account is meant, as `get` asked for it: `sign` asks of the same one. */
type Which = { account: string; key?: string; person?: string };
function certificateOf(own: string, which: Which, field: string, given: unknown): CertificateHandle {
  const { certificate, chain } = given as Awaited<ReturnType<CertificateHandle["read"]>>;
  return Object.freeze({
    async sign(bytes: Uint8Array, scheme: string) {
      if (!(bytes instanceof Uint8Array) || typeof scheme !== "string")
        throw new TypeError(`${own}.${field}.sign takes the bytes, a Uint8Array, and how, such as "rsa-pkcs1-sha256"`);
      const body = { ...which, field, certificate, scheme, bytes: toBase64(bytes) };
      return Uint8Array.from(atob((await ask("sign", body)) as string), (one) => one.charCodeAt(0));
    },
    read: async () => ({ certificate, chain: [...chain] }),
  });
}
/** What an account holds, as the code gets it. */
async function held(own: string, { auth }: Account, which: Which): Promise<unknown> {
  const values = (await ask("get", which)) as Record<string, unknown>;
  for (const [field, { field: kind }] of Object.entries(auth.fields))
    if (kind === "certificate" && values[field]) values[field] = certificateOf(own, which, field, values[field]);
  return values;
}

function one(
  name: string,
  account: Account,
): OneAccount<unknown> | PersonAccount<unknown> | ManyAccounts<unknown> | ManyPersonAccounts<unknown> {
  const own = `ctx.accounts.${name}`;
  /** Only the app's own code can say so, of a sign-in it made. */
  const connected = async (body: () => { as: string }) => {
    if (account.auth.auth !== "held")
      throw new TypeError(`${own}.connected is for an account with auth: held(), and people connect this one`);
    await ask("connected", { account: name, ...body() });
  };
  if (account.many) {
    /** Which one of them, and whose where each person has their own. */
    const which = (what: string, key: unknown, who: unknown) => ({
      ...keyed(`${own}.${what}`, key),
      ...(account.scope === "person" ? named(`${own}.${what}`, who) : {}),
    });
    const many: ManyPersonAccounts<unknown> = {
      get: async (key, who) => held(own, account, { account: name, ...which("get", key, who) }),
      async list(who) {
        const whose = account.scope === "person" ? named(`${own}.list`, who) : {};
        return (await ask("list", { account: name, ...whose })) as Awaited<ReturnType<ManyAccounts<unknown>["list"]>>;
      },
      async remove(key, who) {
        await ask("remove", { account: name, ...which("remove", key, who) });
      },
      connected: (key, as, who) =>
        connected(() => ({ ...which("connected", key, who), ...signedInAs(`${own}.connected`, as) })),
      async needsReconnect(key, reason, who) {
        await ask("needs-reconnect", {
          account: name,
          reason: String(reason),
          ...which("needsReconnect", key, who),
        });
      },
    };
    return many;
  }
  if (account.scope === "person") {
    const theirs: PersonAccount<unknown> = {
      get: async (who) => held(own, account, { account: name, ...named(`${own}.get`, who) }),
      connected: (as, who) =>
        connected(() => ({ ...signedInAs(`${own}.connected`, as), ...named(`${own}.connected`, who) })),
      async needsReconnect(reason, who) {
        const whose = named(`${own}.needsReconnect`, who);
        await ask("needs-reconnect", { account: name, reason: String(reason), ...whose });
      },
    };
    return theirs;
  }
  const shared: OneAccount<unknown> = {
    get: () => held(own, account, { account: name }),
    connected: (who) => connected(() => signedInAs(`${own}.connected`, who)),
    async needsReconnect(reason) {
      await ask("needs-reconnect", { account: name, reason: String(reason) });
    },
  };
  return shared;
}

export const accountsOf = (accounts: Record<string, Account> = {}) =>
  Object.freeze(
    Object.fromEntries(Object.entries(accounts).map(([name, account]) => [name, Object.freeze(one(name, account))])),
  );
