import { useAgents, useConfirmGadget, useDenyGadget, useGadgetPairRequest, useMe } from "@agenteschat/client";
import { workspaceLabel, workspaceNotes } from "@agenteschat/client/lib/deletion";
import { errorText } from "@agenteschat/client/lib/errors";
import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { AgentSticker, Alert, Button, EmptyState, Field, Input, Locked, Select } from "@agenteschat/ui";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingLine } from "@/components/Loading";
import { lookOf } from "@/lib/look";
import { isGoneCode } from "@/pages/ConnectPage";

export type CharmOutcome = "confirmed" | "denied";

/** Where the confirmation sits: a page's card or a dialog's body and footer. */
export interface CharmFrame {
  body: ReactNode;
  /** The buttons; on an ending, what `ended` gave. */
  actions: ReactNode;
}

/**
 * Accepting a Charm by the code it shows (ADR 0295): what asked, the code to compare, the name to give it and the
 * workspace, then Accept or "It wasn't me". The same in `/conectar-charm` (its QR code), in "Connect a Charm" (its code
 * typed, like a TV's) and in the window that opens by itself when a Charm asks. `orgId` is picked first (the workspace
 * the window was opened in) unless the Charm asked for another; `ended` is what an ending offers (Close, Go to
 * agentes).
 */
export function CharmConfirm({
  code,
  orgId: preferred,
  frame,
  ended,
  onDone,
}: {
  code: string;
  orgId?: string;
  frame: (parts: CharmFrame) => ReactNode;
  ended: ReactNode;
  onDone?: (outcome: CharmOutcome) => void;
}) {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const request = useGadgetPairRequest(code);
  const confirm = useConfirmGadget();
  const deny = useDenyGadget();
  const orgs = me.data?.organizations ?? [];
  const [orgId, setOrgId] = useState<string | undefined>(undefined);
  const agents = useAgents(orgId ?? "", !!orgId).data;
  const lodi = agents ? rightHandOf(agents) : undefined;
  const [outcome, setOutcome] = useState<CharmOutcome | null>(null);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstName = me.data?.user.name.trim().split(/\s+/)[0] ?? "";
  const [name, setName] = useState<string | null>(null);
  const shownName = name ?? (firstName ? t("gadgetConnect.defaultName", { name: firstName }) : "Charm");

  // A Charm that asked me is for the workspace I asked from; otherwise the one this was opened in, or the first.
  const invited = request.data?.invitedOrgId ?? null;
  useEffect(() => {
    if (invited && orgs.some((o) => o.id === invited)) setOrgId(invited);
    else if (!orgId) setOrgId(orgs.find((o) => o.id === preferred)?.id ?? orgs[0]?.id);
  }, [orgId, orgs, invited, preferred]);
  useEffect(() => {
    const data = request.data;
    if (!data || outcome) return;
    const left = Date.parse(data.expiresAt) - Date.now();
    if (Number.isNaN(left)) return;
    if (left <= 0) return setExpired(true);
    const timer = setTimeout(() => setExpired(true), Math.min(left, 2_147_000_000));
    return () => clearTimeout(timer);
  }, [request.data, outcome]);

  const fail = (err: unknown) => (isGoneCode(err) ? setExpired(true) : setError(errorText(t, err)));
  const settle = (done: CharmOutcome) => {
    setOutcome(done);
    onDone?.(done);
  };

  if (outcome === "confirmed") {
    return frame({
      body: (
        <EmptyState title={t("gadgetConnect.doneTitle")}>
          {t("gadgetConnect.done", { name: lodi?.name ?? "" })}
        </EmptyState>
      ),
      actions: ended,
    });
  }
  if (outcome === "denied") {
    return frame({
      body: (
        <EmptyState icon="block" title={t("gadgetConnect.deniedTitle")}>
          {t("gadgetConnect.denied")}
        </EmptyState>
      ),
      actions: ended,
    });
  }
  if (expired || (request.isError && isGoneCode(request.error))) {
    return frame({
      body: (
        <EmptyState icon="waiting" title={t("gadgetConnect.expiredTitle")}>
          {t("gadgetConnect.expired")}
        </EmptyState>
      ),
      actions: ended,
    });
  }
  if (request.isError) {
    return frame({
      body: <Alert>{errorText(t, request.error)}</Alert>,
      actions: <Button onClick={() => void request.refetch()}>{t("common.retry")}</Button>,
    });
  }
  if (request.isPending || me.isPending || !request.data) {
    return frame({
      body: (
        <div className="stack-4" aria-busy="true">
          <span className="small muted">{t("gadgetConnect.loading")}</span>
          <LoadingLine width={240} />
        </div>
      ),
      actions: null,
    });
  }

  const info = request.data;
  const org = orgs.find((o) => o.id === orgId);
  const notes = workspaceNotes(t, i18n.language, orgs);
  const busy = confirm.isPending || deny.isPending;
  return (
    <form
      className="charm-confirm"
      onSubmit={(e) => {
        e.preventDefault();
        if (!org || busy) return;
        setError(null);
        confirm.mutate(
          { orgId: org.id, userCode: code, name: shownName.trim() || undefined },
          { onSuccess: () => settle("confirmed"), onError: fail },
        );
      }}
    >
      {frame({
        body: (
          <div className="stack-4 charm-confirm__body">
            <span className="small muted">{t("gadgetConnect.lead")}</span>
            <p className="connect-page__code" role="img" aria-label={`${t("gadgetConnect.code")}: ${info.userCode}`}>
              {info.userCode}
            </p>
            <div className="connect-page__computer">
              <AgentSticker appearance={lookOf(lodi)} mood="wave" size={72} seed="gadget" />
              <span className="list-col">
                {lodi && <span className="machine-row__name">{t("gadgetConnect.talksTo", { name: lodi.name })}</span>}
                {(info.model || info.firmware) && (
                  <span className="small muted">
                    {t("gadgetConnect.model", { model: info.model || "—", firmware: info.firmware || "—" })}
                  </span>
                )}
              </span>
            </div>
            <Alert tone="neutral">{t("gadgetConnect.warning")}</Alert>
            <Locked when={busy}>
              <div className="stack-4 charm-confirm__fields">
                <Field label={t("gadgetConnect.name")} id="charm-name">
                  <Input id="charm-name" value={shownName} maxLength={60} onChange={(e) => setName(e.target.value)} />
                </Field>
                {orgs.length > 1 && (
                  <Field label={t("gadgetConnect.org")} id="charm-org">
                    <Select
                      value={orgId}
                      onValueChange={setOrgId}
                      options={orgs.map((o) => ({ value: o.id, label: workspaceLabel(o.name, notes.get(o.id)) }))}
                    />
                  </Field>
                )}
              </div>
            </Locked>
            {error && <Alert>{error}</Alert>}
          </div>
        ),
        actions: (
          <>
            <Button
              type="button"
              variant="ghost"
              loading={deny.isPending}
              disabled={busy}
              onClick={() => {
                setError(null);
                deny.mutate(code, { onSuccess: () => settle("denied"), onError: fail });
              }}
            >
              {t("gadgetConnect.deny")}
            </Button>
            <Button type="submit" variant="primary" loading={confirm.isPending} disabled={busy || !org}>
              {t("gadgetConnect.confirm")}
            </Button>
          </>
        ),
      })}
    </form>
  );
}
