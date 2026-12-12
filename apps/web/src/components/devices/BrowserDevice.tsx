import type { DevicesList, PersonalBrowser } from "@agenteschat/client";
import { browserAccess, browserPairingText, browserStatus, LINK_POLL_MS } from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import {
  Button,
  Card,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  GroupHeading,
  Icon,
  Input,
  Locked,
  SettingRow,
  SettingRows,
  Switch,
  useNow,
} from "@agenteschat/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { CommandBlock } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { FlowFooter, type FlowProps } from "./flow";
import { OwnerLine, StatusPill } from "./parts";
import { useDevices, usePairBrowser, useRemoveBrowser, useUpdateBrowser } from "./queries";

type Details = { browser: PersonalBrowser; list: DevicesList };

/** Only a redemption of this very code advances the dialog, even with another profile joining concurrently. */
export function BrowserFlow({ onClose, onBack, setTitle }: FlowProps) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const make = usePairBrowser(org.id);
  const pair = make.data;
  const now = useNow(pair ? 1000 : false);
  const expired = !!pair && Date.parse(pair.expiresAt) <= now;
  const list = useDevices(org.id, pair && !expired ? LINK_POLL_MS : false);
  const browser = list.data?.browsers?.find((b) => b.id === pair?.id);
  const title = browser ? browser.name : t("devices.browser.connect");
  useEffect(() => setTitle(title), [title, setTitle]);
  if (browser && list.data) return <BrowserSettings browser={browser} list={list.data} onClose={onClose} />;
  return (
    <>
      <DialogBody>
        <p>{t("devices.browser.setup")}</p>
        {pair && !expired ? (
          <>
            <CommandBlock command={browserPairingText(pair)} labelled />
            <p className="small muted">{t("devices.browser.paste")}</p>
          </>
        ) : expired ? (
          <p role="status">{t("devices.browser.expired")}</p>
        ) : (
          <p className="small muted">{t("devices.browser.access")}</p>
        )}
        {make.isError && <p role="alert">{errorText(t, make.error)}</p>}
        {pair && list.isError && <p role="alert">{errorText(t, list.error)}</p>}
      </DialogBody>
      <FlowFooter onClose={onClose} onBack={onBack}>
        {pair && !expired ? (
          <Button onClick={onClose}>{t("common.close")}</Button>
        ) : (
          <Button variant="primary" loading={make.isPending} onClick={() => make.mutate()}>
            {t("devices.browser.generate")}
          </Button>
        )}
      </FlowFooter>
    </>
  );
}

export function BrowserRow({ browser, list }: Details) {
  const { t } = useTranslation();
  const { me } = useOrg();
  const [open, setOpen] = useState(false);
  const agents = browserAccess(list, browser);
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: Matches the kit List and its other device rows. */}
      <div role="listitem" className="ac-list__row dv-row">
        <span className="dv-pic">
          <Icon name="globe" size={20} />
        </span>
        <span className="dv-row__main">
          <Button variant="bare" className="dv-row__name machine-row__name ac-captop" onClick={() => setOpen(true)}>
            {browser.name}
          </Button>
          <span className="dv-row__kind">{t("devices.browser.title")}</span>
        </span>
        <span className="dv-row__status">
          <StatusPill status={browserStatus(browser)} />
        </span>
        <span className="dv-row__people">
          <OwnerLine device={{ ownerUserId: me.user.id }} />
          <span className="dv-row__who">{agents.map((a) => a.name).join(", ") || t("devices.browser.none")}</span>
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

function BrowserSettings({ browser, list, onClose }: Details & { onClose: () => void }) {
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
          <>
            <GroupHeading level={3} title={t("devices.removeTitle", { name: browser.name })} />
            <p>{t("devices.browser.remove")}</p>
          </>
        ) : (
          <Locked when={busy || !editable}>
            <Field label={t("devices.name")} id="browser-name">
              <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </Field>
            <section className="ac-form" aria-labelledby="browser-agents">
              <GroupHeading level={3} id="browser-agents" title={t("devices.browser.agents")} />
              <p className="small muted">{t("devices.browser.access")}</p>
              {agents.length ? (
                <Card aria-labelledby="browser-agents">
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
                            setAllowed((ids) => (on ? [...ids, agent.id] : ids.filter((id) => id !== agent.id)))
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
            <Button variant="ghost" icon="trash" disabled={busy} onClick={() => setDeleting(true)}>
              {t("devices.remove")}
            </Button>
          }
        >
          <Button disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {editable && (
            <Button
              variant="primary"
              disabled={!name.trim()}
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
