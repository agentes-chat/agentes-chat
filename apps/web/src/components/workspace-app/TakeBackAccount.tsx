import { useTakeBackAppAccount } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { type OwnAccount, takingLine } from "@agenteschat/client/lib/workspace-app-lending";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { softBreaks } from "@/lib/soft-breaks";
import { useToast } from "@/lib/toast";
import { TakeBack } from "./manage/TakeBack";

/**
 * Before a person takes an account of their own back from an app. `of`: which one of many of a kind, without the rest. `onDone`:
 * they did.
 */
export function TakeBackAccount({
  app,
  account,
  of,
  onClose,
  onDone = onClose,
}: {
  app: { id: string; name: string };
  account: OwnAccount;
  of?: { key: string; title: string };
  onClose: () => void;
  onDone?: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const takeBack = useTakeBackAppAccount(org.id, app.id);
  return (
    <TakeBack
      title={softBreaks(
        t("workspaceApps.lending.taking", { account: of?.title ?? account.account, app: app.name }),
        "._",
      )}
      line={takingLine(t, app.name, account)}
      action={t("workspaceApps.lending.takeBack")}
      leave={t("workspaceApps.lending.keep")}
      pending={takeBack.isPending}
      onConfirm={() =>
        takeBack.mutate(
          { account: account.account, ...(of && { key: of.key }) },
          { onSuccess: onDone, onError: (error) => toast.show(errorText(t, error), "error") },
        )
      }
      onClose={onClose}
    />
  );
}
