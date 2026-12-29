import { useSignIns, useSignOutOthers } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { signInPlace, signInProgram, signInWhen } from "@agenteschat/client/lib/sign-ins";
import { Button, Dialog, DialogBody, DialogFooter, SettingRow, SettingRows } from "@agenteschat/ui";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useToast } from "@/lib/toast";

/**
 * Sua conta › Recent sign-ins (ADR 0353): each with its browser or app, how and from where, and the two ways
 * out for one that wasn't theirs. Signing out the others is done at once: this browser stays signed in.
 */
export function RecentSignInsDialog({
  open,
  onClose,
  onNewPassword,
}: {
  open: boolean;
  onClose: () => void;
  onNewPassword: () => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const list = useSignIns();
  const others = useSignOutOthers();
  const { refetch } = list;
  // What Your account read when it opened may be old by now.
  useEffect(() => {
    if (open) void refetch();
  }, [open, refetch]);
  const refused = list.data?.refused ?? 0;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("signIns.recent.title")}
      description={t("signIns.recent.notYou")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        {refused > 0 && <p>{t("signIns.recent.refused", { count: refused })}</p>}
        {list.data ? (
          <SettingRows dialog>
            {(list.data.recent ?? []).map((s) => {
              const place = signInPlace(i18n.language, s);
              return (
                <SettingRow
                  key={`${s.at} ${s.client} ${s.program} ${s.address}`}
                  title={signInProgram(t, s)}
                  value={s.current && t("signIns.recent.here")}
                  status={
                    <>
                      {signInWhen(t, i18n.language, s)}
                      {place && <br />}
                      {place}
                    </>
                  }
                />
              );
            })}
          </SettingRows>
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void refetch()} />
        ) : (
          <LoadingList count={3} />
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onNewPassword} disabled={others.isPending}>
          {t("shell.newPassword")}
        </Button>
        <Button
          variant="primary"
          loading={others.isPending}
          disabled={others.isPending}
          onClick={() =>
            others.mutate(undefined, {
              onSuccess: () => toast.show(t("signIns.recent.signedOutOthers")),
              onError: (error) => toast.show(errorText(t, error), "error"),
            })
          }
        >
          {t("signIns.recent.signOutOthers")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
