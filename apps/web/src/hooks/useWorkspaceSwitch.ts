import type { ApiClient } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { switchAccount } from "@/lib/accounts";
import { thisMac } from "@/lib/desktop";
import { useToast } from "@/lib/toast";
import { type WorkspaceGroup, type WorkspacePlace, workspaceBeside } from "@/lib/workspaces";
import { readWorkspaceGroups } from "./useWorkspaceGroups";

/** Switching accounts or servers can fail after the menu closes. Keep the exact destination for a retry. */
export function useWorkspaceAction() {
  const { t } = useTranslation();
  const toast = useToast();
  return (action: () => Promise<unknown>) => {
    const run = () => {
      void action().catch((error) => toast.show(errorText(t, error), "error", { label: t("common.retry"), run }));
    };
    return run;
  };
}

/**
 * Opens a workspace that isn't the open account's: another account of this browser on this server (the browser moves
 * to it, ADR 0183), or another server of the desktop app (the window goes there, as the account it belongs to).
 */
export function openElsewhere(api: ApiClient, g: WorkspaceGroup, orgId: string) {
  if (g.sameServer && g.account) return switchAccount(api, g.account.userId, `/org/${orgId}`);
  return thisMac.openWorkspace(g.server, orgId, g.account?.userId);
}

/** How long a page on its way out counts as gone: past it, the person chose to stay (a call asks first). */
const LEAVING_MS = 2000;

/** Goes to the next workspace (1) or the one before (-1), of any server and account the workspace menu lists. */
export function useWorkspaceCycle() {
  const api = useApi();
  const queries = useQueryClient();
  const navigate = useNavigate();
  const { org, me } = useOrg();
  const attempt = useWorkspaceAction();
  const going = useRef<{ to: WorkspacePlace; since: number } | null>(null);
  return (by: 1 | -1) =>
    attempt(async () => {
      const groups = await readWorkspaceGroups(queries, api, { orgs: me.organizations, currentOrgId: org.id });
      const last = going.current;
      const to = workspaceBeside(groups, by, last && performance.now() - last.since < LEAVING_MS ? last.to : null);
      if (!to) return;
      const move = { to, since: performance.now() };
      going.current = move;
      const done = () => {
        if (going.current === move) going.current = null;
      };
      if (to.group.here) return navigate({ to: "/org/$orgId", params: { orgId: to.row.id } }).finally(done);
      return openElsewhere(api, to.group, to.row.id).catch((error) => {
        done();
        throw error;
      });
    })();
}
