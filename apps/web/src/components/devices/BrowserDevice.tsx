import type { DevicesList, PersonalBrowser } from "@agenteschat/client";
import { BROWSER_EXTENSION_STORE_URL } from "@agenteschat/client/lib/browser-extension";
import { browserAccess, browserPairingText, browserStatus, LINK_POLL_MS } from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { isHandheld } from "@agenteschat/client/lib/machines";
import { can } from "@agenteschat/client/lib/permissions";
import { plainHttpServer } from "@agenteschat/client/lib/server";
import {
  Button,
  Card,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  GroupHeading,
  Icon,
  Input,
  Locked,
  SettingRow,
  SettingRows,
  Stack,
  Switch,
  useNow,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { HelpLink } from "@/components/HelpLink";
import { CommandBlock } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { inDesktopApp, takesSignedInLink } from "@/lib/desktop";
import { isLoopbackOrigin, ownOrigins } from "@/lib/public-origin";
import { useToast } from "@/lib/toast";
import type { FlowProps } from "./flow";
import { AccessHint, StatusPill, useOwner } from "./parts";
import { useDevices, usePairBrowser, useRemoveBrowser, useUpdateBrowser } from "./queries";

type Details = { browser: PersonalBrowser; list: DevicesList };

type BrowserAgent = NonNullable<DevicesList["browserAgents"]>[number];

type BrowserStep = "start" | "agents" | "pair" | "code";

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/** The extension's Chrome Web Store page in a new tab. A phone can't install it, so it copies the link instead. */
export function ExtensionStore({
  variant = "default",
  size,
  onOpen,
}: {
  variant?: "primary" | "default";
  size?: "sm";
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  if (isHandheld(navigator.userAgent)) {
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(BROWSER_EXTENSION_STORE_URL);
        toast.show(t("common.copied"));
      } catch {
        toast.show(t("common.unknownError"), "error");
      }
    };
    return (
      <Button size={size} icon="copy" onClick={() => void copy()}>
        {t("devices.browser.copyLink")}
      </Button>
    );
  }
  return (
    <Button asChild size={size} variant={variant}>
      <a href={BROWSER_EXTENSION_STORE_URL} target="_blank" rel="noopener noreferrer" onClick={onOpen}>
        <Icon name="external" /> {t("devices.browser.store")}
      </a>
    </Button>
  );
}

/**
 * Connects a browser: the extension, the agents, then the code. The agents go with the code, so the extension is ready
 * as it connects and nobody has to come back here, or sign in to the web app, to choose them. Only a redemption of
 * this very code advances the dialog, even with another profile joining concurrently.
 */
export function BrowserFlow({ onClose, setTitle }: FlowProps) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const make = usePairBrowser(org.id);
  const pair = make.data;
  const [steps, setSteps] = useState<BrowserStep[]>(["start"]);
  // Back from the store, "I've installed it" is the next thing to press.
  const [storeOpened, setStoreOpened] = useState(false);
  const [chosen, setChosen] = useState<string[]>();
  const now = useNow(pair ? 1000 : false);
  const expired = !!pair && Date.parse(pair.expiresAt) <= now;
  const list = useDevices(org.id, pair && !expired ? LINK_POLL_MS : false);
  const browser = list.data?.browsers?.find((b) => b.id === pair?.id);
  const agents = list.data?.browserAgents ?? [];
  const offered = agents.map((a) => a.id);
  // The only agent there is comes on: it is still the person who continues with it.
  const allowed = (chosen ?? (offered.length === 1 ? offered : [])).filter((id) => offered.includes(id));
  const step = steps.at(-1);
  // Joined with its agents. Without any (none to offer, or a server that doesn't take them with the code), it asks now.
  const ready = !!browser?.agentIds.length && !!make.variables?.agentIds?.length;
  const title = t((browser && !ready) || step === "agents" ? "devices.browser.choose" : "devices.browser.connect");
  useEffect(() => setTitle(title), [title, setTitle]);
  if (browser && list.data)
    return ready ? (
      <BrowserReady agents={browserAccess(list.data, browser)} onClose={onClose} />
    ) : (
      <BrowserSettings browser={browser} list={list.data} onClose={onClose} joining />
    );
  const handheld = isHandheld(navigator.userAgent);
  const pairing = step === "pair" || step === "code";
  const push = (next: BrowserStep) => setSteps((stack) => [...stack, next]);
  const back = () => setSteps(steps.slice(0, -1));
  const connect = () => {
    if (step === "start" && agents.length) return push("agents");
    // Only the screen before the code moves on, once, and only while it still shows: an expired code is replaced in place.
    const proceed = () => setSteps((current) => (current !== steps || pairing ? current : [...steps, "pair"]));
    if (pair && !expired && sameIds(make.variables?.agentIds ?? [], allowed)) proceed();
    else make.mutate({ agentIds: allowed, desktopApp: inDesktopApp() && takesSignedInLink() }, { onSuccess: proceed });
  };
  // The extension takes https, or this same computer: on any other server it would only refuse the code.
  if (ownOrigins().every(plainHttpServer))
    return (
      <>
        <DialogBody>
          <p>
            {t("devices.browser.https")}{" "}
            <HelpLink slug="install-on-a-server" section="reach">
              {t("devices.choose.httpHow")}
            </HelpLink>
          </p>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose}>{t("common.close")}</Button>
        </DialogFooter>
      </>
    );
  // In development Vite proxies the API on the same computer. The extension opens the signed-in web app there.
  const local = pair && isLoopbackOrigin(pair.server) && isLoopbackOrigin(location.origin);
  const here = !!pair && (pair.server === location.origin || local) && !inDesktopApp() && !handheld;
  const showCode = step === "code" || !here;
  const leads = step === "start" && !storeOpened;
  const store = <ExtensionStore variant={leads ? "primary" : "default"} onOpen={() => setStoreOpened(true)} />;
  const next =
    step === "agents" || (handheld && step === "start" && agents.length)
      ? "common.continue"
      : handheld || pairing
        ? "devices.browser.generate"
        : "devices.browser.installed";
  const nextAction = (
    <Button
      variant={leads && !handheld ? "ghost" : "primary"}
      loading={make.isPending}
      disabled={step === "agents" && !allowed.length}
      onClick={connect}
    >
      {t(next)}
    </Button>
  );
  return (
    <>
      <DialogBody>
        {pairing && (!pair || expired) ? (
          <div className="dv-browser-step">
            <EmptyState
              size="panel"
              title={<span role="status">{t("devices.browser.expired")}</span>}
              actions={store}
            />
          </div>
        ) : pairing && pair ? (
          <div
            className="ac-form dv-browser-step"
            key={showCode ? "code" : "extension"}
            data-private=""
            data-agentes-browser-pairing={here ? browserPairingText({ ...pair, server: location.origin }) : undefined}
            data-workspace={org.name}
          >
            {showCode ? (
              <>
                <CommandBlock
                  command={browserPairingText(local ? { ...pair, server: location.origin } : pair)}
                  labelled
                />
                <p className="small muted">{t("devices.browser.paste")}</p>
                <div>{store}</div>
              </>
            ) : (
              <EmptyState size="panel" agent mood="thinking" title={t("devices.browser.confirm")} actions={store}>
                {t("devices.browser.toolbar")}
              </EmptyState>
            )}
          </div>
        ) : step === "agents" ? (
          <Locked when={make.isPending}>
            <BrowserAgents agents={agents} allowed={allowed} onChange={setChosen} />
          </Locked>
        ) : (
          <div className="dv-browser-step">
            <EmptyState
              agent
              size="panel"
              title={t("devices.browser.line")}
              actions={
                <Stack gap={1} align="center">
                  {handheld ? nextAction : store}
                  {handheld ? store : nextAction}
                </Stack>
              }
            >
              {t(handheld ? "devices.browser.setup" : "devices.browser.private")}
            </EmptyState>
          </div>
        )}
        {make.isError && <p role="alert">{errorText(t, make.error)}</p>}
        {pair && list.isError && <p role="alert">{errorText(t, list.error)}</p>}
      </DialogBody>
      {step !== "start" && (
        <DialogFooter
          note={
            <Button variant="ghost" icon="chevronLeft" onClick={back}>
              {t("common.back")}
            </Button>
          }
        >
          {pairing && pair && !expired ? (
            showCode ? (
              <Button onClick={onClose}>{t("common.close")}</Button>
            ) : (
              <Button onClick={() => push("code")}>{t("devices.browser.useCode")}</Button>
            )
          ) : (
            nextAction
          )}
        </DialogFooter>
      )}
    </>
  );
}

/** The extension used the code: what to do next, right here in the app where the agents are. */
function BrowserReady({ agents, onClose }: { agents: BrowserAgent[]; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const only = agents.length === 1 ? agents[0] : undefined;
  return (
    <>
      <DialogBody>
        <div className="dv-browser-step">
          <EmptyState
            size="panel"
            agent
            mood="celebrate"
            title={<span role="status">{t("devices.browser.ready")}</span>}
          >
            {t("devices.browser.access")}
          </EmptyState>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant={only ? "default" : "primary"} onClick={onClose}>
          {t("common.close")}
        </Button>
        {only && (
          <Button asChild variant="primary">
            <Link to="/org/$orgId/dm/agent/$agentId" params={{ orgId: org.id, agentId: only.id }} onClick={onClose}>
              {t("devices.browser.talk", { name: only.name })}
            </Link>
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

/** The agents that may use a browser of the person's, before its code is made and any time after. */
function BrowserAgents({
  agents,
  allowed,
  onChange,
  titled,
}: {
  agents: BrowserAgent[];
  allowed: string[];
  onChange: (ids: string[]) => void;
  /** With its own heading, where the dialog's title says something else. */
  titled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <section className="ac-form dv-browser-step" aria-label={t("devices.browser.agents")}>
      <div>
        {titled && <GroupHeading level={3} title={t("devices.browser.agents")} />}
        <p className="dv-browser-description small muted">{t("devices.browser.access")}</p>
      </div>
      {agents.length ? (
        <Card aria-label={t("devices.browser.agents")}>
          <SettingRows>
            {agents.map((agent) => (
              <SettingRow
                key={agent.id}
                title={agent.name}
                lead={<AgentAvatar agent={agent} name={agent.name} size="sm" />}
              >
                <Switch
                  checked={allowed.includes(agent.id)}
                  onCheckedChange={(on) =>
                    onChange(on ? [...allowed, agent.id] : allowed.filter((id) => id !== agent.id))
                  }
                />
              </SettingRow>
            ))}
          </SettingRows>
        </Card>
      ) : (
        <p className="small muted">{t("devices.browser.empty")}</p>
      )}
    </section>
  );
}

export function BrowserRow({ browser, list }: Details) {
  const { t } = useTranslation();
  const { me } = useOrg();
  const owner = useOwner(me.user.id);
  const [open, setOpen] = useState(false);
  const agents = browserAccess(list, browser);
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: Matches the kit List and its other device rows. */}
      <div role="listitem" className="ac-list__row dv-row dv-row--browser">
        <span className="dv-browser-identity ac-iconline">
          <span className="dv-pic">
            <Icon name="globe" size={20} />
          </span>
          <span className="dv-browser-line ac-actline ac-actline--middle">
            <span className="dv-row__main">
              <Button variant="bare" className="dv-row__name machine-row__name" onClick={() => setOpen(true)}>
                {browser.name}
              </Button>
              <span className="dv-row__kind">{t("devices.browser.title")}</span>
            </span>
            <StatusPill status={browserStatus(browser)} />
          </span>
        </span>
        <span className="dv-row__people">
          <AccessHint
            icon="audienceOwner"
            owner={owner?.name ?? me.user.name}
            who={agents.map((a) => a.name).join(", ") || t("devices.browser.none")}
          />
        </span>
        <span className="dv-row__end">
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="settings"
            aria-label={t("devices.menu", { name: browser.name })}
            onClick={() => setOpen(true)}
          />
        </span>
      </div>
      <Dialog open={open} onOpenChange={setOpen} title={browser.name} closeLabel={t("common.close")}>
        {open && <BrowserSettings browser={browser} list={list} onClose={() => setOpen(false)} />}
      </Dialog>
    </>
  );
}

function BrowserSettings({ browser, list, onClose, joining }: Details & { onClose: () => void; joining?: boolean }) {
  const { org } = useOrg();
  const { t } = useTranslation();
  const toast = useToast();
  const save = useUpdateBrowser(org.id);
  const remove = useRemoveBrowser(org.id);
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState(browser.name);
  const [allowed, setAllowed] = useState(() => browserAccess(list, browser).map((a) => a.id));
  const agents = list.browserAgents ?? [];
  const error = deleting ? remove.error : save.error;
  const editable = can(org, "pair_computers");
  const busy = save.isPending || remove.isPending;
  return (
    <>
      <DialogBody>
        {deleting ? (
          <div>
            <GroupHeading level={3} title={t("devices.removeTitle", { name: browser.name })} />
            <p className="dv-browser-description">{t("devices.browser.remove")}</p>
          </div>
        ) : (
          <Locked when={busy || !editable}>
            {!joining && (
              <Field label={t("devices.name")} id="browser-name">
                <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
              </Field>
            )}
            <BrowserAgents agents={agents} allowed={allowed} onChange={setAllowed} titled={!joining} />
          </Locked>
        )}
        {error && <p role="alert">{errorText(t, error)}</p>}
      </DialogBody>
      {deleting ? (
        <DialogFooter>
          <Button disabled={busy} onClick={() => setDeleting(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(browser.id, {
                onSuccess: () => {
                  toast.show(t("devices.removed", { name: browser.name }));
                  onClose();
                },
              })
            }
          >
            {t("devices.remove")}
          </Button>
        </DialogFooter>
      ) : (
        <DialogFooter
          note={
            !joining && (
              <Button variant="ghost" icon="trash" disabled={busy} onClick={() => setDeleting(true)}>
                {t("devices.remove")}
              </Button>
            )
          }
        >
          <Button disabled={busy} onClick={onClose}>
            {t(joining ? "common.close" : "common.cancel")}
          </Button>
          {editable && (
            <Button
              variant="primary"
              disabled={!name.trim() || (joining && !allowed.length)}
              loading={save.isPending}
              onClick={() =>
                save.mutate({ id: browser.id, name: name.trim(), agentIds: allowed }, { onSuccess: onClose })
              }
            >
              {t("common.save")}
            </Button>
          )}
        </DialogFooter>
      )}
    </>
  );
}
