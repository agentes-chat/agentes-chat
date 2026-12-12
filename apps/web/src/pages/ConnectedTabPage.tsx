import { oauthReturnText } from "@agenteschat/client/lib/errors";
import { Button } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AuthShell } from "@/components/AuthLayout";

/**
 * `/conectado`: the tab a sign-in through the computer opened (ADR 0298), once it ended. The page that started it
 * stays open and heard it, so this one only says how it went, with Fechar as the way out.
 */
export function ConnectedTabPage({ error }: { error?: string }) {
  const { t } = useTranslation();
  return (
    <AuthShell>
      <div className="auth__form">
        <header className="auth__ask">
          <AgentAvatar name="agentes.chat" size="lg" expression={error ? undefined : "happy"} />
          <div className="auth__bubble" aria-live="polite">
            <h1 className="auth__title">{error ? oauthReturnText(t, error) : t("connectFlow.computer.tab.done")}</h1>
            {error && <p className="auth__lead">{t("connectFlow.computer.tab.back")}</p>}
          </div>
        </header>
        <Button onClick={() => window.close()}>{t("common.close")}</Button>
      </div>
    </AuthShell>
  );
}
