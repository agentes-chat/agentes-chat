import { useWaitingOnMe } from "@agenteschat/client";
import { Button, Dialog, DialogBody, DialogFooter } from "@agenteschat/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { type CharmRequest, useCharmFlowIsOpen, useStandingCharmRequest } from "@/lib/charm-requests";
import { CharmConfirm } from "./CharmConfirm";

/**
 * A Charm asked me to connect (ADR 0295): its confirmation opens by itself, on whatever screen I'm on, like a
 * computer's. It stays until closed, also once answered (the ending shows). Closing it leaves an unanswered request in
 * the inbox, where it still waits, and it doesn't open again in this tab. A request that no longer stands (its code ran
 * out, or its Charm moved on to a newer one) never opens. Connect a Charm, when open, answers it in its own window
 * instead.
 */
export function CharmRequests() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const waiting = useWaitingOnMe(org.id);
  const flowOpen = useCharmFlowIsOpen();
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState<CharmRequest | null>(null);
  const next = useStandingCharmRequest(waiting.data?.items, closed);

  useEffect(() => {
    if (!shown && next && !flowOpen) setShown(next);
  }, [shown, next, flowOpen]);

  if (!shown) return null;
  const close = () => {
    setClosed((prev) => new Set(prev).add(shown.id));
    setShown(null);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && close()} title={t("gadgetConnect.asking")} size="sm">
      <CharmConfirm
        key={shown.id}
        code={shown.code}
        orgId={org.id}
        ended={
          <Button variant="primary" onClick={close}>
            {t("common.close")}
          </Button>
        }
        frame={({ body, actions }) => (
          <>
            <DialogBody>{body}</DialogBody>
            {actions && <DialogFooter>{actions}</DialogFooter>}
          </>
        )}
      />
    </Dialog>
  );
}
