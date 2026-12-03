import { and, type Database, eq, schema } from "@agenteschat/db";
import { ConflictError } from "../errors";
import { type GitHubHttp, githubAppCallbackUri } from "./github-app";
import { type GitHubAppInstallDeps, githubAppUserToken, githubUserOf } from "./github-app-installs";
import { githubLogin, rememberGitHubLogin } from "./signature";

/**
 * A person's GitHub account, linked through the server's GitHub App's own sign-in (its client id and secret), so a
 * self-hosted server needs no OAuth app of its own for it. It is kept as the account's `github` sign-in row (GitHub's
 * user id), which is what maps a comment on GitHub to its member (`github-events.ts`) and credits commits
 * (`signature.ts`); where the server also signs in with GitHub, the same row signs in.
 */

const { accounts } = schema;

/** GitHub's page where the person lets the app know who they are; it comes back to the app's callback. */
export function githubLinkAuthorizeUrl(clientId: string, publicUrl: string, state: string) {
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", githubAppCallbackUri(publicUrl));
  url.searchParams.set("state", state);
  return url.toString();
}

/**
 * Links the GitHub account behind an authorization code to the person. One GitHub account maps to one person here
 * (`github_link.other_user`); a person linked to another GitHub account moves to this one, which they just proved.
 */
export async function linkGitHubAccount(
  deps: { db: Database } & Pick<GitHubAppInstallDeps, "http">,
  app: { clientId: string; clientSecret: string },
  userId: string,
  code: string,
) {
  const github = await githubUserOf(deps, await githubAppUserToken(deps, app, code));
  const accountId = String(github.id);
  rememberGitHubLogin(accountId, github.login);
  await deps.db.transaction(async (tx) => {
    const [taken] = await tx
      .select({ userId: accounts.userId })
      .from(accounts)
      .where(and(eq(accounts.providerId, "github"), eq(accounts.accountId, accountId)))
      .limit(1);
    if (taken?.userId === userId) return;
    if (taken) {
      throw new ConflictError("This GitHub account is linked to another account here", "github_link.other_user");
    }
    const now = new Date();
    const moved = await tx
      .update(accounts)
      .set({ accountId, accessToken: null, refreshToken: null, idToken: null, scope: null, updatedAt: now })
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "github")))
      .returning({ id: accounts.id });
    if (moved.length === 0) {
      await tx
        .insert(accounts)
        .values({ id: crypto.randomUUID(), accountId, providerId: "github", userId, createdAt: now, updatedAt: now });
    }
  });
  return github;
}

/** The person's linked GitHub account: whether there is one, and its login now (null when GitHub didn't say). */
export async function linkedGitHub(db: Database, http: GitHubHttp, userId: string) {
  const [row] = await db
    .select({ accountId: accounts.accountId })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "github")))
    .limit(1);
  if (!row) return { linked: false, login: null };
  return { linked: true, login: /^\d{1,20}$/.test(row.accountId) ? await githubLogin(http, row.accountId) : null };
}
