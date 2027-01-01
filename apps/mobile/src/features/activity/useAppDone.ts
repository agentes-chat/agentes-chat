import { type AppNotification, useNotificationAction } from "@agenteschat/client";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/ui";
import { useErrorToast, useOrgId } from "../shared/hooks";

/** All a Workspace app's row or card stands for marked done at once (ADR 0409 §11), with the way back for a moment. */
export function useAppDone() {
  const { t } = useTranslation();
  const { mutateAsync: act } = useNotificationAction(useOrgId());
  const toast = useToast();
  const refused = useErrorToast();
  return useCallback(
    (item: AppNotification, app: string) => {
      act({ type: "appDone", item, app })
        .then(({ ids }) =>
          toast({
            title: t("mobile.activity.doneAllToast", { count: ids.length }),
            action: {
              label: t("mobile.activity.undo"),
              onPress: () => void act({ type: "undoneMany", ids }).catch(refused),
            },
          }),
        )
        .catch(refused);
    },
    [act, t, toast, refused],
  );
}
