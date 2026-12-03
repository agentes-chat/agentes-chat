import { GITHUB_APP_TOKEN } from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import { connectorScope } from "../connectors/catalog";
import { activeConnections } from "../connectors/connections";
import { standingRefusal } from "../standing";
import { CONNECTOR_ALL, grantedScopeKeys, grantKey } from "../tools/scopes";
import {
  type AppPermissions,
  boundInstallations,
  type GitHubAppConfig,
  type GitHubHttp,
  installationReposToken,
} from "./github-app";
import { hostOfEntry, teamGitConnection } from "./hosts";
import { agentRepositoryList } from "./repos";

export const GH_TOKEN_FRESH_MS = 45 * 60_000;
export const GH_TOKEN_REPOS_MAX = 500;

const PR_READS = { checks: "read", statuses: "read", actions: "read" } as const;

export function ghPermissions(write: boolean): AppPermissions[] {
  const pulls = write ? "write" : "read";
  return [
    { contents: "read", pull_requests: pulls, ...PR_READS },
    { contents: "read", pull_requests: pulls },
  ];
}

export function ghAccess(keys: Set<string>, connectionId: string) {
  const all = keys.has(grantKey(connectionId, CONNECTOR_ALL));
  const write = all || keys.has(grantKey(connectionId, connectorScope("github", "pr.write")));
  return { read: write || keys.has(grantKey(connectionId, connectorScope("github", "pr.read"))), write };
}

export function ghInstallationFor(
  list: readonly string[],
  installs: ReadonlyArray<{ installationId: number; accountLogin: string }>,
): { installationId: number; repositories?: string[] } | null {
  if (list.length === 0) return installs[0] ? { installationId: installs[0].installationId } : null;
  const entries = list.filter((e) => hostOfEntry(e) === "github").map((e) => e.toLowerCase());
  for (const entry of entries) {
    const owner = entry.split("/")[0] ?? "";
    const install = installs.find((i) => i.accountLogin.toLowerCase() === owner);
    if (!install) continue;
    if (entries.includes(`${owner}/*`)) return { installationId: install.installationId };
    const repositories = entries
      .filter((e) => e.startsWith(`${owner}/`))
      .map((e) => e.slice(owner.length + 1))
      .slice(0, GH_TOKEN_REPOS_MAX);
    return { installationId: install.installationId, repositories };
  }
  return null;
}

export async function agentGhToken(
  deps: { db: Database; github: { app: GitHubAppConfig; http: GitHubHttp } | null },
  orgId: string,
  agentId: string,
): Promise<string | null> {
  const github = deps.github;
  if (!github) return null;
  const connection = teamGitConnection(await activeConnections(deps.db, orgId), "github");
  if (!connection) return null;
  const access = ghAccess(await grantedScopeKeys(deps.db, orgId, agentId), connection.id);
  if (!access.read) return null;
  const [agent] = await deps.db
    .select({ archivedAt: schema.agents.archivedAt, orgId: schema.agents.orgId })
    .from(schema.agents)
    .where(eq(schema.agents.id, agentId));
  if (!agent || agent.orgId !== orgId || agent.archivedAt || (await standingRefusal(deps.db, orgId, agentId))) {
    return null;
  }
  const installs = await boundInstallations(deps.db, orgId);
  const pick = ghInstallationFor(await agentRepositoryList(deps.db, orgId, agentId), installs);
  if (!pick) return null;
  const minted = await installationReposToken(
    github.app,
    github.http,
    { db: deps.db, orgId },
    pick.installationId,
    ghPermissions(access.write),
    pick.repositories,
    GH_TOKEN_FRESH_MS,
  );
  return minted && GITHUB_APP_TOKEN.test(minted.token) ? minted.token : null;
}
