import type { Database } from "@agenteschat/db";
import { can, getMembership } from "../organizations";
import type { TitleProvider } from "../project-reconcile";
import type { ProjectContext } from "../project-sync";
import { boundInstallations, installationToken } from "./github-app";
import type { GitHubAppAccess } from "./github-call";

const query = `query PublicProject($owner:String!,$number:Int!,$cursor:String){
 organization(login:$owner){
 projectV2(number:$number){
 id public items(first:25,after:$cursor){
 pageInfo{hasNextPage endCursor}
 nodes{id content{... on Issue{id title repository{id visibility}}}}
 }
 }
 }
}`;

interface ProjectPage {
  id: string;
  public: boolean;
  items: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: Array<{
      id: string;
      content?: { id?: string; title?: string; repository?: { id: string; visibility: string } } | null;
    }>;
  };
}

/** Only an explicitly selected public repository in a public organization project is eligible here. */
export function publicProjectPage(page: ProjectPage, expectedId: string, destinations: ReadonlySet<string>) {
  if (page.public !== true || page.id !== expectedId) throw new Error("project.denied");
  const { nodes, pageInfo } = page.items;
  if (pageInfo.hasNextPage && !pageInfo.endCursor) throw new Error("project.cursor");
  return {
    items: nodes.flatMap(({ id: itemId, content }) => {
      if (
        !content?.id ||
        !content.title ||
        content.repository?.visibility !== "PUBLIC" ||
        !destinations.has(content.repository.id)
      )
        return [];
      return [{ id: content.id, fields: { title: content.title, itemId, destination: content.repository.id } }];
    }),
    ...(pageInfo.hasNextPage && pageInfo.endCursor ? { next: pageInfo.endCursor } : {}),
  };
}

export function githubProjects(
  db: Database,
  access: GitHubAppAccess,
  selection: {
    allowTitleWrites?: boolean;
    number: number;
    destinations: ReadonlySet<string>;
    active: (ctx: ProjectContext) => Promise<boolean>;
  },
): TitleProvider {
  async function installation(ctx: ProjectContext) {
    if (ctx.provider !== "github" || !(await selection.active(ctx))) return null;
    const member = await getMembership(db, ctx.actorId, ctx.orgId);
    if (!member || !can(member, "manage_connectors") || !can(member, "post")) return null;
    return (await boundInstallations(db, ctx.orgId)).find(
      (i) => String(i.installationId) === ctx.connectionId && i.accountType === "Organization",
    );
  }
  return {
    id: "github",
    capabilities: { destination: true, drafts: false, webhooks: false, comments: false },
    authorize: async (ctx, op) => (op === "read" || selection.allowTitleWrites === true) && !!(await installation(ctx)),
    async setTitle(ctx, change) {
      if (!selection.allowTitleWrites) throw new Error("project.denied");
      const page = await this.items(ctx, change.cursor);
      const fresh = page.items.find((row) => row.id === change.resource);
      if (!fresh || fresh.fields.destination !== change.destination || fresh.fields.title !== change.expected)
        throw new Error("project.stale");
      const binding = await installation(ctx);
      const app = access.app();
      if (!binding || !app) throw new Error("project.denied");
      const token = await installationToken(app, access.http, { db, orgId: ctx.orgId }, binding.installationId, {
        issues: "write",
      });
      if (!token || !(await installation(ctx))) throw new Error("project.denied");
      const response = await access.http.fetch(new URL("/graphql", access.http.apiUrl), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: { authorization: "Bearer " + token, "content-type": "application/json", "user-agent": "agenteschat" },
        body: JSON.stringify({
          query: "mutation PublishTitle($input:UpdateIssueInput!){updateIssue(input:$input){issue{id title}}}",
          variables: { input: { id: change.resource, title: change.title, clientMutationId: change.delivery } },
        }),
      });
      if (!response.ok) throw new Error("project.unavailable");
      const result = (await response.json()) as {
        errors?: unknown[];
        data?: { updateIssue?: { issue?: { id: string; title: string } } };
      };
      const saved = result.data?.updateIssue?.issue;
      if (result.errors?.length || saved?.id !== change.resource || saved.title !== change.title)
        throw new Error("project.unconfirmed");
    },
    async items(ctx, cursor) {
      const binding = await installation(ctx);
      const app = access.app();
      if (!binding || !app) throw new Error("project.denied");
      const token = await installationToken(app, access.http, { db, orgId: ctx.orgId }, binding.installationId, {
        organization_projects: "read",
        issues: "read",
      });
      if (!token) throw new Error("project.denied");
      const response = await access.http.fetch(new URL("/graphql", access.http.apiUrl), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: { authorization: "Bearer " + token, "content-type": "application/json", "user-agent": "agenteschat" },
        body: JSON.stringify({
          query,
          variables: { owner: binding.accountLogin, number: selection.number, cursor: cursor ?? null },
        }),
      });
      if (!response.ok) throw new Error("project.unavailable");
      const result = (await response.json()) as {
        errors?: unknown[];
        data?: { organization?: { projectV2?: ProjectPage } };
      };
      const page = result.data?.organization?.projectV2;
      if (result.errors?.length || !page || !(await installation(ctx))) throw new Error("project.denied");
      return publicProjectPage(page, ctx.remoteProject, selection.destinations);
    },
  };
}
