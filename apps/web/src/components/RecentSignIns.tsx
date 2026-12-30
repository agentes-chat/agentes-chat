import { type RecentSignIn, useSignIns, useSignOutOthers } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { shortAddress, signInLine, signInPlace, signInProgram, signInWhen } from "@agenteschat/client/lib/sign-ins";
import { Button, Dialog, DialogBody, DialogFooter, Icon, Tip } from "@agenteschat/ui";
import { anyFlagUrl } from "@agenteschat/ui/brand/all-flags";
import { type ClipboardEvent, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useToast } from "@/lib/toast";
import { rowTip } from "./tasks/TaskBits";
import "./recent-sign-ins.css";

/** One sign-in, one line at any width; whole in its tip (a resting pointer, the keys' focus, a tap). */
function SignInRow({ signIn: s }: { signIn: RecentSignIn }) {
  const { t, i18n } = useTranslation();
  const { icon, words, day, time, address } = signInLine(t, i18n.language, s);
  const title = signInProgram(t, s);
  const detail = [signInWhen(t, i18n.language, s), signInPlace(s)].filter(Boolean);
  const flag = anyFlagUrl(s.country);
  return (
    <Tip
      look="ac-msg__tip tm-tip"
      className="signins__row"
      tip={rowTip(title, detail)}
      tabIndex={0}
      aria-description={detail.join(". ")}
    >
      <span className="signins__what">
        <Icon name={icon} size={16} />
        <span className="signins__words">
          <b>{words[0]}</b>
          {words.slice(1).map((word) => (
            <span key={word}>{` · ${word}`}</span>
          ))}
        </span>
        {s.current && <span className="signins__here">{t("signIns.recent.here")}</span>}
      </span>
      <time className="signins__when" dateTime={s.at}>
        {`${day} ${time}`}
      </time>
      <span className="signins__from">
        {flag && <img src={flag} alt={s.countryName ?? s.country ?? ""} width={18} height={12} />}
        {address && <span className="signins__address">{address}</span>}
      </span>
    </Tip>
  );
}

/** What is copied from the list has its addresses whole. */
function copyWhole(e: ClipboardEvent, signIns: RecentSignIn[]) {
  const seen = String(window.getSelection());
  let whole = seen;
  for (const { address } of signIns) if (address) whole = whole.replaceAll(shortAddress(address), address);
  if (whole === seen) return;
  e.clipboardData.setData("text/plain", whole);
  e.preventDefault();
}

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
  const { t } = useTranslation();
  const toast = useToast();
  const list = useSignIns();
  const others = useSignOutOthers();
  const { refetch } = list;
  // What Your account read when it opened may be old by now.
  useEffect(() => {
    if (open) void refetch();
  }, [open, refetch]);
  const recent = list.data?.recent ?? [];
  const refused = list.data?.refused ?? 0;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("signIns.recent.title")}
      description={t("signIns.recent.notYou")}
      closeLabel={t("common.close")}
    >
      <DialogBody>
        {refused > 0 && <p>{t("signIns.recent.refused", { count: refused })}</p>}
        {list.data ? (
          <div className="signins">
            <ul className="signins__rows" onCopy={(e) => copyWhole(e, recent)}>
              {recent.map((s) => (
                <li key={`${s.at} ${s.client} ${s.program} ${s.address}`}>
                  <SignInRow signIn={s} />
                </li>
              ))}
            </ul>
          </div>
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
