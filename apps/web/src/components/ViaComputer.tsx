import { ApiError, keys, useCompleteOAuth, useRelayOpen } from "@agenteschat/client";
import type { BrandLook } from "@agenteschat/client/lib/brand-look";
import { errorText, oauthReturnText } from "@agenteschat/client/lib/errors";
import { parseRelayReturn, useRelayWatch } from "@agenteschat/client/lib/relay";
import { Alert, Button, Dialog, DialogBody, DialogFooter, Disclosure, Field, Input } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandArt } from "@/components/BrandArt";
import { useOrg } from "@/components/org-context";
import { useDesktopHere } from "@/hooks/useDesktopHere";
import { inDesktopApp } from "@/lib/desktop";
import { useToast } from "@/lib/toast";

/** How long the dialog waits for a desktop app to answer before saying none did. */
const ANSWER_MS = 5_000;
/** A sign-in's state lives 10 minutes on the server (`OAUTH_STATE_TTL_MS`). */
const STATE_MS = 10 * 60_000;
/** What a refused paste reads as: the sign-in is gone, so only a new one helps. */
const GONE = new Set(["oauth.link_expired", "oauth.link_used", "not_found", "connector.relay_gone"]);

/**
 * A sign-in through the computer (ADR 0298): the vendor sends it back only to an app on the person's computer, where
 * the agentes.chat desktop app catches it and hands it to this server. The dialog stays while the vendor's page opens in
 * a tab of its own, says which of the person's computers answered ("ready on Ana's MacBook"), offers to open it on one
 * of them from here, and takes the address the sign-in ended on when no app caught it. It closes once the sign-in
 * ends here; how it failed is said in place, each with one way on.
 */
export function ViaComputer({
  name,
  look,
  start,
  onRestart,
  onNeither,
  onClose,
}: {
  name: string;
  look: BrandLook;
  start: { authorizeUrl: string; pendingId: string };
  /** A new sign-in, the same way. */
  onRestart: () => void;
  /** The vendor refused this way too: the dialog's other ways in (an admin's own app), or why there are none. */
  onNeither: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const qc = useQueryClient();
  const toast = useToast();
  const { devices, done } = useRelayWatch(start.pendingId);
  const complete = useCompleteOAuth(org.id);
  const openOn = useRelayOpen(org.id);
  const inApp = inDesktopApp();
  // No app for this system (a tablet): the address it ends on is the way, said first.
  const noBuild = useDesktopHere() === null && !inApp;
  const [opened, setOpened] = useState<string | null>(null);
  const [quiet, setQuiet] = useState(false);
  const [expired, setExpired] = useState(false);
  const [pasted, setPasted] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const answer = setTimeout(() => setQuiet(true), ANSWER_MS);
    const expiry = setTimeout(() => setExpired(true), STATE_MS);
    return () => {
      clearTimeout(answer);
      clearTimeout(expiry);
    };
  }, []);

  const finished = (connectionId: string | undefined) => {
    if (!connectionId) return;
    void qc.invalidateQueries({ queryKey: keys.connections(org.id) });
    void qc.invalidateQueries({ queryKey: keys.customServers(org.id) });
    void qc.invalidateQueries({ queryKey: keys.access(org.id) });
    toast.show(t("connectors.connectedToast", { name }), "success");
    onClose();
  };
  const ended = done?.connectionId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it ends
  useEffect(() => finished(ended), [ended]);

  const ready = devices.filter((d) => !d.busy);
  const busy = devices.find((d) => d.busy);
  const failed = done?.error
    ? done.error === "cancelled"
      ? t("connectFlow.computer.failed", { name })
      : oauthReturnText(t, done.error)
    : null;
  const gone = expired || problem === "gone";

  const continueThere = () => {
    // Opened in the click itself, so no popup blocker stands in the way; the dialog stays.
    window.open(start.authorizeUrl, "_blank", "noopener");
    setOpened("");
  };
  const paste = (e: FormEvent) => {
    e.preventDefault();
    // What was pasted is never said back nor kept: the code in it is good for one sign-in.
    const back = parseRelayReturn(pasted);
    if (!back) return setProblem(t("connectFlow.computer.paste.wrong", { name }));
    if ("error" in back) {
      setPasted("");
      return setProblem(t("connectFlow.computer.failed", { name }));
    }
    setProblem(null);
    complete.mutate(back, {
      onSuccess: (result) => finished(result.connectionId),
      onError: (error) => {
        setPasted("");
        const code = error instanceof ApiError ? error.code : undefined;
        setProblem(code && GONE.has(code) ? "gone" : errorText(t, error, i18n.language));
      },
    });
  };

  const status = gone ? (
    <Alert tone="neutral">{t("connectFlow.computer.expired")}</Alert>
  ) : failed ? (
    <Alert tone="neutral">{failed}</Alert>
  ) : busy ? (
    <Alert tone="neutral">{t("connectFlow.computer.busy", { device: busy.device, name })}</Alert>
  ) : ready.length > 0 ? (
    <p className="small" role="status">
      {t("connectFlow.computer.ready", { device: ready.map((d) => d.device).join(", ") })}
    </p>
  ) : noBuild ? (
    <p className="small" role="status">
      {t("connectFlow.computer.noBuild")}
    </p>
  ) : quiet ? (
    <p className="small" role="status">
      {t("connectFlow.computer.notFound")}{" "}
      <a href="/download" target="_blank" rel="noreferrer">
        {t("connectFlow.computer.download")}
      </a>
    </p>
  ) : null;

  const pasteForm = (
    <form className="cflow__key" onSubmit={paste} noValidate>
      <Field
        label={t("connectFlow.computer.paste.label")}
        id="cflow-relay-paste"
        error={problem && problem !== "gone" ? problem : undefined}
        example={t("connectFlow.computer.paste.own")}
      >
        <Input
          value={pasted}
          onChange={(e) => {
            setPasted(e.target.value);
            setProblem(null);
          }}
          placeholder="http://127.0.0.1"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Button type="submit" disabled={!pasted.trim()} loading={complete.isPending}>
        {t("connectFlow.computer.paste.finish")}
      </Button>
    </form>
  );

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("connectFlow.computer.title", { name })}
      description={t("connectFlow.computer.body", { name })}
      closeLabel={t("common.close")}
      className="store-dialog cflow"
      cover={<BrandArt look={look} template="pattern" surface="--surface-raised" />}
    >
      <DialogBody className="cflow__body">
        {status}
        {opened !== null && !gone && !failed && (
          <p className="small muted" role="status">
            {opened
              ? t("connectFlow.computer.openedOn", { device: opened })
              : t("connectFlow.computer.waiting", { name })}
          </p>
        )}
        {noBuild || busy ? (
          pasteForm
        ) : (
          <Disclosure summary={t("connectFlow.computer.paste.open")}>{pasteForm}</Disclosure>
        )}
      </DialogBody>
      <DialogFooter
        bar
        note={
          opened !== null && !gone && !failed ? (
            <Button variant="ghost" size="sm" onClick={onNeither}>
              {t("connectFlow.computer.notWorking")}
            </Button>
          ) : undefined
        }
      >
        {gone || failed ? (
          <Button variant="primary" onClick={onRestart}>
            {t("connectFlow.computer.startAgain")}
          </Button>
        ) : (
          <>
            {!inApp &&
              ready.map((d) => (
                <Button
                  key={d.deviceId}
                  loading={openOn.isPending && openOn.variables?.deviceId === d.deviceId}
                  onClick={() =>
                    openOn.mutate(
                      { pendingId: start.pendingId, authorizeUrl: start.authorizeUrl, deviceId: d.deviceId },
                      {
                        onSuccess: () => setOpened(d.device),
                        onError: (error) =>
                          error instanceof ApiError && GONE.has(error.code ?? "")
                            ? setProblem("gone")
                            : toast.show(errorText(t, error, i18n.language), "error"),
                      },
                    )
                  }
                >
                  {t("connectFlow.computer.openOn", { device: d.device })}
                </Button>
              ))}
            <Button variant="primary" onClick={continueThere}>
              {t("connectFlow.computer.continue", { name })}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}
