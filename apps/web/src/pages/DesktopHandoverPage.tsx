import { Button } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/context";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AuthShell } from "@/components/AuthLayout";
import { takeFragmentParam } from "@/lib/fragment";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { notedSignInOnThisMac, takeReturnOnThisMac } from "@/lib/this-mac-proof";

/** How long the page waits for the sign-in and the page after it before it says they didn't finish. */
export const HANDOVER_WAIT_MS = 3 * 60_000;

/** Back where the person was: the page before this one, else the app's start. */
function goBack() {
  if (window.history.length > 1) window.history.back();
  else window.location.assign("/");
}

/**
 * In the app's window, or the browser a connect link opened: the one-time sign-in it carried, taken out of the address
 * and the history at once, then traded for a session of its own (`POST /api/auth/sign-in/one-time-token`), which goes
 * to `to`, else to the page the app was asked to sign in again from (`saveReturnOnThisMac`). Refused (expired, already
 * used): the way to sign in by hand, which still goes on to `to`. The server not answering, or nothing leaving this page
 * within `HANDOVER_WAIT_MS` (a page the window handed to the browser): what didn't finish, Back and Try again. Cancel
 * goes back while it waits.
 */
export function DesktopHandoverPage({ to }: { to?: string }) {
  const { t } = useTranslation();
  const auth = useAuth();
  const [phase, setPhase] = useState<"waiting" | "refused" | "noAnswer" | "timedOut">("waiting");
  const [attempt, setAttempt] = useState(0);
  const ran = useRef(-1);
  const token = useRef<string | null>(null);
  const signedIn = useRef(false);

  useEffect(() => {
    if (ran.current === attempt) return;
    if (ran.current < 0) token.current = takeFragmentParam("token");
    ran.current = attempt;
    setPhase("waiting");
    const next = () => window.location.assign(to ?? takeReturnOnThisMac() ?? "/");
    if (signedIn.current) return next();
    if (!token.current) return setPhase("refused");
    auth.signInOneTime(token.current).then(
      (r) => {
        if (!r.ok) return setPhase("refused");
        // A whole load: the session is new, so everything is asked again with it.
        signedIn.current = true;
        storage.remove(STORAGE_KEYS.signedOut);
        notedSignInOnThisMac();
        next();
      },
      () => setPhase("noAnswer"),
    );
  }, [auth, to, attempt]);

  useEffect(() => {
    if (phase !== "waiting") return;
    const timer = setTimeout(() => setPhase("timedOut"), HANDOVER_WAIT_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  const service = to?.startsWith("/api/app/github-app/") ? "GitHub" : t("auth.desktop.signInService");
  const [title, lead] =
    phase === "refused"
      ? [t("auth.desktop.handoverFailed"), t("auth.desktop.handoverFailedLead")]
      : phase === "waiting"
        ? [t("auth.desktop.handover"), null]
        : [
            t("auth.desktop.notFinished", { service }),
            t(phase === "noAnswer" ? "auth.desktop.noAnswer" : "auth.desktop.noAnswerIn"),
          ];
  return (
    <AuthShell>
      <div className="auth__form">
        <header className="auth__ask">
          <AgentAvatar name="agentes.chat" size="lg" state={phase === "waiting" ? "writing" : undefined} />
          <div className="auth__bubble" key={phase} aria-live="polite">
            <h1 className="auth__title">{title}</h1>
            {lead && <p className="auth__lead">{lead}</p>}
          </div>
        </header>
        {phase === "refused" ? (
          <Button
            variant="primary"
            onClick={() => window.location.assign(to ? `/login?${new URLSearchParams({ redirect: to })}` : "/login")}
          >
            {t("common.continue")}
          </Button>
        ) : phase === "waiting" ? (
          <Button onClick={goBack}>{t("common.cancel")}</Button>
        ) : (
          <>
            <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
              {t("common.retry")}
            </Button>
            <Button onClick={goBack}>{t("common.back")}</Button>
          </>
        )}
      </div>
    </AuthShell>
  );
}
