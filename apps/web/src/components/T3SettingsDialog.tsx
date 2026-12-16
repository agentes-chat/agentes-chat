import { type ExternalAgent, keys, type T3Action, type T3Settings, useChannels, useMembers } from "@agenteschat/client";
import { conversationCopy } from "@agenteschat/client/lib/conversation-copy";
import { AGENT_HANDLE } from "@agenteschat/client/lib/new-agent";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, Checkbox, Dialog, DialogBody, DialogFooter, Field, Input, OptionList, Select } from "@agenteschat/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useCopy } from "@/components/machine-bits";
import { useOrg } from "./org-context";

export function T3SettingsDialog({
  agent,
  mcpUrl,
  hasToken,
  tokenCreatedAt,
  onToken,
  onMade,
  onClose,
}: {
  mcpUrl: string;
  hasToken: boolean;
  tokenCreatedAt: string | null;
  onToken?: (action: "newToken" | "revoke") => void;
  agent: ExternalAgent["agent"] | null;
  onMade: (x: ExternalAgent) => void;
  onClose: () => void;
}) {
  const { org, me } = useOrg();
  const qc = useQueryClient();
  const api = useApi().externalAgents;
  const { t, i18n } = useTranslation();
  const guide = conversationCopy(i18n.language).t3;
  const copy = useCopy();
  const [issued, setIssued] = useState<{ createdAt: string | null; value: string } | null>(null);
  const token = issued && issued.createdAt === tokenCreatedAt && hasToken ? issued.value : "";
  const [scope, setScope] = useState<"personal" | "workspace">("personal");
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [url, setUrl] = useState("");
  const [authorize, setAuthorize] = useState("");
  const [options, setOptions] = useState<T3Settings>({});
  const [thread, setThread] = useState("");
  const [search, setSearch] = useState("");
  const [users, setUsers] = useState<string[]>([]);
  const [channels, setChannels] = useState<string[]>([]);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const status = useQuery({
    queryKey: ["t3", org.id, me.user.id, agent?.id, tokenCreatedAt],
    enabled: !!agent,
    queryFn: () => api.t3(org.id, agent?.id ?? "", { action: "status" }),
    gcTime: 0,
  });
  const data = status.isError ? undefined : status.data;
  const verifiedAt = data?.oauthCode ? data.oauthVerifiedAt : hasToken && data?.identityVerifiedAt;
  const at = agent?.handle || handle.trim() || "t3code";
  const shared = agent ? agent.scope !== "personal" : scope === "workspace";
  const action = async (input?: T3Action) => {
    setBusy(true);
    setError(false);
    try {
      if (!agent) {
        const created = await api.createT3(org.id, { name, handle, scope });
        setIssued({ createdAt: created.externalAgent.tokenCreatedAt, value: created.token });
        onMade(created.externalAgent);
        return;
      }
      if (input) {
        const result = await api.t3(org.id, agent.id, input);
        if (input.action === "list") {
          setOptions(result);
          setThread("");
          setAccepted(false);
          return;
        }
        setAuthorize(result.authorize ?? "");
        if (input.action === "disconnect") {
          await Promise.all([status.refetch(), qc.invalidateQueries({ queryKey: keys.externalAgents(org.id) })]);
          onClose();
          return;
        }
      } else {
        setAuthorize("");
        await qc.invalidateQueries({ queryKey: keys.externalAgents(org.id) }, { throwOnError: true });
      }
      await status.refetch({ throwOnError: true });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const choices = (items: { value: string; label: string }[], selected: string[], update: (values: string[]) => void) =>
    items.map(({ value, label }) => (
      <label htmlFor={`t3-${value}`} key={value} className="apps-field">
        <Checkbox
          id={`t3-${value}`}
          checked={selected.includes(value)}
          onCheckedChange={(checked) => update(checked ? [...selected, value] : selected.filter((x) => x !== value))}
        />
        {label}
      </label>
    ));
  return (
    <Dialog
      open
      title={agent ? t("externalAgents.t3.title", { name: agent.name }) : t("externalAgents.t3.add")}
      closeLabel={t("common.close")}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogBody className="apps-token">
        <div className="stack-8">
          <p>{guide.guide}</p>
          <div>
            <Button
              size="sm"
              type="button"
              icon="copy"
              disabled={!AGENT_HANDLE.test(at) || !mcpUrl}
              onClick={() => void copy(guide.prompt(at, mcpUrl), t("externalAgents.grokCopied"))}
            >
              {t("externalAgents.grokCopy")}
            </Button>
          </div>
        </div>
        {token && (
          <div className="stack-8">
            <p>{guide.secure}</p>
            <div>
              <Button
                icon="copy"
                onClick={async () => {
                  if (await copy(token, t("apps.tokens.copied"))) setIssued(null);
                }}
              >
                {t("apps.tokens.copy")}
              </Button>
            </div>
          </div>
        )}
        <p>{t("externalAgents.t3.help")}</p>
        {shared && <p>{t("externalAgents.t3.warning")}</p>}
        {!agent ? (
          <>
            <AgentAvatar size="lg" name={t("externalAgents.t3.name")} appearance={{ mark: "t3" }} />
            <Field label={t("externalAgents.name")} id="t3-name">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
            </Field>
            <Field label={t("externalAgents.handle")} id="t3-handle">
              <Input value={handle} onChange={(e) => setHandle(e.target.value)} maxLength={32} />
            </Field>
            {can(org, "manage_agents") && (
              <OptionList
                aria-label={t("externalAgents.add")}
                value={scope}
                onValueChange={setScope}
                options={[
                  { value: "personal" as const, title: t("externalAgents.forMe") },
                  { value: "workspace" as const, title: t("externalAgents.forWorkspace") },
                ]}
              />
            )}
            <Button disabled={busy || !name.trim() || !handle.trim()} onClick={() => void action()}>
              {t("externalAgents.create")}
            </Button>
          </>
        ) : (
          <>
            {status.isLoading && <p>{t("externalAgents.t3.loading")}</p>}
            {data && (
              <div className="stack-8 small">
                <p>
                  <strong>{guide.bridge}</strong> · {t("externalAgents.t3.status", { state: data.state })}{" "}
                  {data.environmentId} {data.threadId} {data.projectId}{" "}
                  {data.expires && new Date(data.expires).toLocaleString()}
                </p>
                <p>
                  <strong>{guide.reverse}</strong> ·{" "}
                  {data.oauthCode ? "OAuth" : hasToken ? guide.issued : guide.missing} · {mcpUrl}
                </p>
                <p>
                  <strong>{guide.identity}</strong> · @{agent.handle} ·{" "}
                  {verifiedAt ? `${guide.verified} · ${new Date(verifiedAt).toLocaleString()}` : guide.unverified}
                </p>
              </div>
            )}
            {!!data?.oauthChoices?.length && (
              <div className="stack-8 small">
                <p>{guide.matchOAuth}</p>
                {data.oauthChoices.map(({ value, label }) => (
                  <div key={value} className="row">
                    <span>
                      {label} · <code>{value}</code>{" "}
                      {data.oauthCode === value && (data.oauthVerifiedAt ? guide.verified : guide.unverified)}
                    </span>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void action({ action: "reverse_oauth", code: data.oauthCode === value ? null : value })
                      }
                    >
                      {data.oauthCode === value ? guide.unlinkOAuth : guide.linkOAuth}
                    </Button>
                  </div>
                ))}
              </div>
            )}
            {onToken && !token && data && data.state !== "managed" && (
              <div className="row">
                <Button size="sm" disabled={busy} onClick={() => onToken("newToken")}>
                  {t("externalAgents.newToken")}
                </Button>
                {hasToken && (
                  <Button size="sm" disabled={busy} onClick={() => onToken("revoke")}>
                    {t("externalAgents.revoke")}
                  </Button>
                )}
              </div>
            )}
            {data?.threadId && shared && <BoundAccess data={data} />}
            {data?.state === "waiting" && <p>{t("externalAgents.t3.waiting")}</p>}
            {(data?.state === "uncertain" || data?.state === "unresolved") && <p>{t("externalAgents.t3.uncertain")}</p>}
            {confirm && (
              <p>
                {t("externalAgents.t3.revoke")} {data?.threadId && guide.disconnect}
              </p>
            )}
            {data && data.state !== "managed" && (
              <>
                {!data.url && (
                  <Field label={t("externalAgents.t3.url")} id="t3-url">
                    <Input value={url} onChange={(e) => setUrl(e.target.value)} />
                  </Field>
                )}
                {authorize ? (
                  <a className="ac-link" href={authorize} target="_blank" rel="noreferrer">
                    {t("externalAgents.t3.approve")}
                  </a>
                ) : (
                  <Button
                    disabled={busy || !(data.url || url)}
                    onClick={() => void action({ action: "connect", url: data.url || url })}
                  >
                    {t("externalAgents.t3.connect")}
                  </Button>
                )}
                {data.state === "connected" && (
                  <>
                    <Field label={t("externalAgents.t3.search")} id="t3-search">
                      <Input value={search} maxLength={256} onChange={(e) => setSearch(e.target.value)} />
                    </Field>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void action({ action: "list", environmentId: options.environmentId ?? undefined, search })
                      }
                    >
                      {t("externalAgents.t3.list")}
                    </Button>
                    {options.environments && (
                      <Field label={t("externalAgents.t3.env")} id="t3-env">
                        <Select
                          value={options.environmentId ?? ""}
                          options={options.environments}
                          onValueChange={(environmentId) => void action({ action: "list", environmentId, search })}
                        />
                      </Field>
                    )}
                    {options.threads?.length === 0 && <p>{t("externalAgents.t3.empty")}</p>}
                    {!!options.threads?.length && (
                      <Field label={t("externalAgents.t3.thread")} id="t3-thread">
                        <Select
                          value={thread}
                          options={options.threads}
                          onValueChange={(value) => {
                            setThread(value);
                            setAccepted(false);
                          }}
                        />
                      </Field>
                    )}
                    {thread && shared && (
                      <Access
                        choices={choices}
                        users={users}
                        channels={channels}
                        setUsers={setUsers}
                        setChannels={setChannels}
                      />
                    )}
                    {thread && (
                      <>
                        <p>
                          {t("agentHubWeb.t3Warning")} {options.environmentId} · {thread}
                        </p>
                        <label htmlFor="t3-consent">
                          <Checkbox id="t3-consent" checked={accepted} onCheckedChange={setAccepted} />
                          {t("externalAgents.t3.accept")}
                        </label>
                        <Button
                          variant="primary"
                          disabled={busy || !accepted || (shared && !users.length)}
                          onClick={() =>
                            void action({
                              action: "bind",
                              environmentId: options.environmentId ?? "",
                              threadId: thread,
                              users,
                              channels,
                              acknowledged: true,
                            })
                          }
                        >
                          {t("externalAgents.save")}
                        </Button>
                      </>
                    )}
                  </>
                )}
              </>
            )}
            {data && data.state !== "managed" && data.state !== "disconnected" && (
              <Button
                disabled={busy}
                onClick={() => (confirm ? void action({ action: "disconnect" }) : setConfirm(true))}
              >
                {confirm ? t("externalAgents.t3.confirm") : t("externalAgents.t3.disconnect")}
              </Button>
            )}
          </>
        )}
        {(error || status.isError) && <p role="alert">{t("externalAgents.t3.error")}</p>}
      </DialogBody>
      <DialogFooter>
        {agent && (
          <Button disabled={busy} onClick={() => void action()}>
            {t("externalAgents.t3.refresh")}
          </Button>
        )}
        <Button disabled={busy} onClick={onClose}>
          {t("common.close")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
function Access({
  choices,
  users,
  channels,
  setUsers,
  setChannels,
}: {
  choices: (
    items: { value: string; label: string }[],
    selected: string[],
    update: (values: string[]) => void,
  ) => React.ReactNode;
  users: string[];
  channels: string[];
  setUsers: (v: string[]) => void;
  setChannels: (v: string[]) => void;
}) {
  const { org } = useOrg();
  const people = useMembers(org.id);
  const rooms = useChannels(org.id);
  const { t } = useTranslation();
  return (
    <>
      <p>{t("externalAgents.t3.people")}</p>
      {choices(
        (people.data ?? []).map((p) => ({ value: p.userId, label: p.name || p.email })),
        users,
        setUsers,
      )}
      <p>{t("externalAgents.t3.channels")}</p>
      {choices(
        (rooms.data ?? []).map((c) => ({ value: c.id, label: c.name })),
        channels,
        setChannels,
      )}
    </>
  );
}

function BoundAccess({ data }: { data: T3Settings }) {
  const { org } = useOrg();
  const people = useMembers(org.id);
  const rooms = useChannels(org.id);
  const { t } = useTranslation();
  return (
    <>
      <p>{t("externalAgents.t3.people")}</p>
      <p>
        {people.data
          ?.filter((p) => data.users?.includes(p.userId))
          .map((p) => p.name || p.email)
          .join(", ")}
      </p>
      <p>{t("externalAgents.t3.channels")}</p>
      <p>
        {rooms.data
          ?.filter((c) => data.channels?.includes(c.id))
          .map((c) => c.name)
          .join(", ")}
      </p>
    </>
  );
}
