import { useKeepTwoStep } from "@agenteschat/client";
import { twoStepDay } from "@agenteschat/client/lib/two-step";
import { Button, CloseButton, Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useNoticeClosed } from "@/components/NoticeStack";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/**
 * On top of the work area while two-step sign-in is about to go off by itself (ADR 0352): somebody signing in said the
 * app and the codes are lost. The email about it reaches that same mailbox, so whoever is signed in hears it here too.
 */
export function TwoStepEndingBanner() {
  const { t, i18n } = useTranslation();
  const { me } = useOrg();
  const toast = useToast();
  const keep = useKeepTwoStep();
  const offAt = me.user.twoStepOffAt;
  const notice = useNoticeClosed(`two-step.${offAt}`);
  if (!offAt || notice.closed) return null;
  return (
    <section className="outages" aria-label={t("twoStep.title")}>
      <div className="outage hold-banner" role="status">
        <Icon name="lock" size={20} className="outage__icon" />
        <span className="outage__text">
          <b>{t("twoStep.title")}</b>
          <span>{t("twoStep.ending", { day: twoStepDay(i18n.language, offAt) })}</span>
        </span>
        <span className="outage__acts">
          <Button
            size="sm"
            variant="primary"
            loading={keep.isPending}
            disabled={keep.isPending}
            onClick={() => keep.mutate(undefined, { onSuccess: () => toast.show(t("twoStep.kept")) })}
          >
            {t("twoStep.keep")}
          </Button>
        </span>
        <CloseButton label={t("common.close")} className="outage__close" onClick={notice.close} />
      </div>
    </section>
  );
}
