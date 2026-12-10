import { useCreateGadgetInvite, useWaitingOnMe } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Alert, Button, DialogBody, Field, Input, PixelSpinner } from "@agenteschat/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CommandBlock } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { useCharmFlowOpen, useStandingCharmRequest } from "@/lib/charm-requests";
import { CharmConfirm } from "./CharmConfirm";
import { FlowFooter, type FlowProps } from "./flow";

/** The wait is kept for 30 minutes (`GADGET_INVITE_TTL_MS`): open longer, the window asks again before it ends. */
const KEEP_WAITING_MS = 20 * 60_000;

/** A code as typed: letters and digits, upper case (`k7q-4zp` is `K7Q4ZP`). */
const typedCode = (text: string) =>
  text
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
/** The code as the Charm groups it, three and three ("K7Q-4ZP"), while it is typed: letters and numbers only. */
const codeMask = (text: string) => {
  const code = typedCode(text);
  return code.length > 3 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
};

/**
 * "Agentes Charm" in Connect a device (ADR 0295), like pairing a TV: the steps to get the Charm on the Wi-Fi with this
 * server's address, and a field for the code it shows. While open, the person waits for their Charm from this network:
 * "Ask to connect" on a Charm here brings its request to this window, which turns into its confirmation, as a typed
 * code does.
 */
export function CharmFlow({ onClose, onBack, setTitle }: FlowProps) {
  const { t } = useTranslation();
  const { org } = useOrg();
  useCharmFlowOpen();
  const invite = useCreateGadgetInvite(org.id);
  const waiting = useWaitingOnMe(org.id);
  const [typed, setTyped] = useState("");
  const [code, setCode] = useState<string | null>(null);
  // Requests left with Back: the steps stay, and a newer request still comes.
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [askedId, setAskedId] = useState<string | null>(null);
  const { mutate } = invite;

  useEffect(() => setTitle(t("devices.charm.title")), [setTitle, t]);
  // Opening the wait twice is harmless: the server keeps one per person and workspace.
  useEffect(() => {
    mutate();
    const timer = setInterval(() => mutate(), KEEP_WAITING_MS);
    return () => clearInterval(timer);
  }, [mutate]);

  // A Charm that asked me while this is open, and whose code still stands: its confirmation, here.
  const asked = useStandingCharmRequest(waiting.data?.items, left);
  useEffect(() => {
    if (asked && !code) {
      setCode(asked.code);
      setAskedId(asked.id);
    }
  }, [asked, code]);
  const back = () => {
    if (askedId) setLeft((prev) => new Set(prev).add(askedId));
    setAskedId(null);
    setCode(null);
  };

  if (code) {
    return (
      <CharmConfirm
        key={code}
        code={code}
        orgId={org.id}
        ended={
          <Button variant="primary" onClick={onClose}>
            {t("common.close")}
          </Button>
        }
        frame={({ body, actions }) => (
          <>
            <DialogBody>{body}</DialogBody>
            <FlowFooter onClose={onClose} onBack={back}>
              {actions}
            </FlowFooter>
          </>
        )}
      />
    );
  }

  const data = invite.data;
  const ready = typedCode(typed).length >= 6;
  return (
    <form
      className="charm-confirm"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) {
          setAskedId(null);
          setCode(typedCode(typed));
        }
      }}
    >
      <DialogBody>
        <div className="stack-4 charm-confirm__body">
          {invite.isError && (
            <div className="stack-4">
              <Alert>{errorText(t, invite.error)}</Alert>
              <Button onClick={() => mutate()}>{t("common.retry")}</Button>
            </div>
          )}
          <ol className="machine-pair__steps apps-steps small">
            <li>
              <span className="apps-step">
                <span>{t("devices.charm.step1")}</span>
                {data?.installUrl && (
                  <Button asChild icon="external">
                    <a href={data.installUrl} target="_blank" rel="noopener noreferrer">
                      {t("devices.charm.open")}
                    </a>
                  </Button>
                )}
              </span>
            </li>
            <li>
              <span className="apps-step">
                <span>{t("devices.charm.step2")}</span>
                {data ? (
                  <CommandBlock labelled command={data.server} />
                ) : (
                  <span className="machine-command dv-cmd" aria-busy="true">
                    <PixelSpinner size={14} label={t("common.loading")} />
                  </span>
                )}
              </span>
            </li>
            <li>{t("devices.charm.step3")}</li>
          </ol>
          <Field label={t("devices.charm.code")} id="charm-code" example={t("devices.charm.codeFormat")}>
            <Input
              id="charm-code"
              value={typed}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="characters"
              onChange={(e) => setTyped(codeMask(e.target.value))}
            />
          </Field>
          {data && (
            <p className="setup-progress setup-progress--line ac-iconline small muted" role="status">
              <PixelSpinner size={14} label={t("devices.charm.waiting")} />
              <span>{t("devices.charm.waitingHelp")}</span>
            </p>
          )}
        </div>
      </DialogBody>
      <FlowFooter onClose={onClose} onBack={onBack}>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={!ready}>
          {t("common.continue")}
        </Button>
      </FlowFooter>
    </form>
  );
}
