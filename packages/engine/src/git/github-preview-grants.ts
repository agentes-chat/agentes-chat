import type { KeyWrapper } from "@agenteschat/adapters";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { githubRef } from "@agenteschat/live/github";
import { openSecret, type SealedSecret, sealSecret } from "../crypto";
import { getMembership } from "../organizations";
import { boundInstallations, type GitHubHttp } from "./github-app";
import { type GitHubAppInstallDeps, githubAppUserToken, githubUserOf } from "./github-app-installs";
import { publicGitHubReads } from "./github-resources";

interface Grant {
  identity: string;
  account: string;
  expires: number;
  sealed: SealedSecret;
  app: string;
}
const grants = new WeakMap<Database, Map<string, Grant>>();
const key = (org: string, user: string) => JSON.stringify([org, user]);
const aad = (id: string, g: Pick<Grant, "identity" | "account" | "app">) =>
  JSON.stringify(["github-preview", id, g.identity, g.account, g.app]);
async function linked(db: Database, userId: string) {
  const { accounts } = schema;
  return (
    await db
      .select({ id: accounts.id, account: accounts.accountId, at: accounts.updatedAt })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "github")))
      .limit(1)
  )[0];
}
export function revokeGitHubPreview(db: Database, orgId: string, userId: string) {
  grants.get(db)?.delete(key(orgId, userId));
}
export function clearGitHubPreviews(db: Database, userId: string) {
  const store = grants.get(db);
  if (store) for (const id of store.keys()) if (JSON.parse(id)[1] === userId) store.delete(id);
}
export async function authorizeGitHubPreview(
  deps: { db: Database; wrapper: KeyWrapper } & Pick<GitHubAppInstallDeps, "http">,
  app: { clientId: string; clientSecret: string },
  orgId: string,
  userId: string,
  code: string,
) {
  const { db, wrapper } = deps;
  const row = await linked(db, userId);
  if (!row || !(await getMembership(db, userId, orgId))) return false;
  const token = await githubAppUserToken(deps, app, code);
  const person = await githubUserOf(deps, token);
  if (String(person.id) !== row.account) return false;
  const id = key(orgId, userId);
  const grant = {
    app: app.clientId,
    identity: JSON.stringify([row.id, row.at]),
    account: row.account,
    expires: Date.now() + 3600000,
  };
  const sealed = await sealSecret(wrapper, token, aad(id, grant));
  const store = grants.get(db) ?? new Map<string, Grant>();
  for (const [k, value] of store) if (value.expires <= Date.now()) store.delete(k);
  store.set(id, { ...grant, sealed });
  grants.set(db, store);
  return true;
}
export async function privateGitHubPreview(
  db: Database,
  wrapper: KeyWrapper,
  http: GitHubHttp,
  clientId: string,
  orgId: string,
  userId: string,
  url: string,
) {
  const id = key(orgId, userId);
  const grant = grants.get(db)?.get(id);
  const ref = githubRef(url);
  if (!grant || !ref || grant.app !== clientId) return null;
  const active = async () => {
    if (grants.get(db)?.get(id) !== grant || grant.expires <= Date.now()) return false;
    const row = await linked(db, userId);
    return (
      row?.account === grant.account &&
      JSON.stringify([row.id, row.at]) === grant.identity &&
      !!(await getMembership(db, userId, orgId))
    );
  };
  if (!(await active())) return null;
  const binding = (await boundInstallations(db, orgId)).find(
    (i) => i.accountLogin.toLowerCase() === ref.repository.split("/")[0],
  );
  if (!binding) return null;
  const token = await openSecret([wrapper], grant.sealed, aad(id, grant));
  const read = async (path: string) => {
    const res = await http.fetch(http.apiUrl + path, {
      headers: { authorization: "Bearer " + token, accept: "application/vnd.github+json", "user-agent": "agenteschat" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401 && grants.get(db)?.get(id) === grant) revokeGitHubPreview(db, orgId, userId);
    return res.ok ? res.json() : null;
  };
  const viewer = (await read("/user")) as { id?: number } | null;
  if (String(viewer?.id) !== grant.account) return null;
  let allowed = false;
  for (let page = 1; page <= 5; page++) {
    const data = (await read(
      "/user/installations/" + binding.installationId + "/repositories?per_page=100&page=" + page,
    )) as { repositories?: { full_name: string; private: boolean }[] } | null;
    if (!Array.isArray(data?.repositories)) return null;
    if (data.repositories.some((r) => r.private && r.full_name.toLowerCase() === ref.repository)) {
      allowed = true;
      break;
    }
    if (data.repositories.length < 100) break;
  }
  if (!allowed || !(await active())) return null;
  const result = await publicGitHubReads(http, token)(
    { orgId, connection: String(binding.installationId), viewer: userId, grantVersion: grant.identity },
    url,
  );
  if (
    !result ||
    !(await active()) ||
    !(await boundInstallations(db, orgId)).some((i) => i.installationId === binding.installationId)
  )
    return null;
  return result;
}
