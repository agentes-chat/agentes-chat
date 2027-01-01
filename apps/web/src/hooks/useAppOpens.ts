import { useApi } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { type AppOpenKind, appOpenPath } from "@agenteschat/client/lib/workspace-app-page";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/**
 * Opens in the product what the page of `app`, by its id, asks for. Whoever may not see a page about the app reads it in
 * the product's words and stays where they are.
 */
export function useAppOpens(app: string) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { history } = useRouter();
  const api = useApi();
  const toast = useToast();
  return (kind: AppOpenKind, id: string) =>
    void appOpenPath(api, org.id, app, kind, id).then(
      (path) => path && history.push(path),
      (error: unknown) => toast.show(errorText(t, error), "error"),
    );
}
