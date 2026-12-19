import { Button, Card, EmptyState } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { CenteredLayout } from "@/components/AuthLayout";
import { CharmConfirm } from "@/components/devices/CharmConfirm";

/**
 * `/conectar-charm?code=`: a Charm shows its code with a QR code (ADR 0295). The person, signed in, compares the
 * code, names it, picks the workspace and accepts, or says it wasn't them. The Charm then talks for them to the agents
 * they may talk to, their assistant first, each in their DM with it.
 */
export function GadgetConnectPage({ code }: { code: string }) {
  const { t } = useTranslation();
  const shell = (children: React.ReactNode) => (
    <CenteredLayout narrow>
      <Card padded as="div" className="connect-page charm-confirm">
        {children}
      </Card>
    </CenteredLayout>
  );
  if (!code) {
    return shell(
      <EmptyState icon="computer" title={t("gadgetConnect.title")}>
        {t("gadgetConnect.missing")}
      </EmptyState>,
    );
  }
  return (
    <CharmConfirm
      code={code}
      ended={
        <Button asChild variant="primary">
          <Link to="/">{t("gadgetConnect.home")}</Link>
        </Button>
      }
      frame={({ body, actions }) =>
        shell(
          <>
            <h1 className="page-title">{t("gadgetConnect.title")}</h1>
            {body}
            {actions && <div className="connect-page__actions">{actions}</div>}
          </>,
        )
      }
    />
  );
}
