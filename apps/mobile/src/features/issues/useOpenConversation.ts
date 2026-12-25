import { type Issue, useApi } from "@agenteschat/client";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { useOrgId } from "../shared/hooks";
import { taskConversationHref } from "./logic";

/** Opens the task's conversation (ADR 0145), made on first use, at `messageId` when one is named. */
export function useOpenConversation() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const api = useApi();
  const toast = useToast();
  return useCallback(
    (i: Pick<Issue, "id" | "conversation">, messageId?: string | null) => {
      void (async () => {
        try {
          const at = i.conversation ?? (await api.issues.conversation(orgId, i.id));
          router.push(taskConversationHref(at, messageId));
        } catch {
          toast({ title: t("mobile.app.failed"), icon: "x" });
        }
      })();
    },
    [api, orgId, toast, t],
  );
}
