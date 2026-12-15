import { type SharingPolicy, type SharingSettings, useApi } from "@agenteschat/client";
import { Button, Card, CheckboxPill, Field, Input, Select } from "@agenteschat/ui";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import "./sharing.css";

function Rule({
  label,
  value,
  channels,
  fallback,
  change,
}: {
  label: string;
  value: SharingPolicy | null;
  channels: SharingSettings["channels"];
  fallback?: string;
  change: (next: SharingPolicy | null) => void;
}) {
  const { t } = useTranslation();
  const uid = useId();
  const options = (["private", "ask", "trusted", "anywhere"] as const).map((mode) => ({
    value: mode,
    label: t(`dataSharing.${mode}`),
  }));
  return (
    <div>
      <div className="sharing-rule">
        <span>{label}</span>
        <Select
          aria-label={label}
          value={value?.mode ?? "inherit"}
          options={fallback ? [{ value: "inherit", label: fallback }, ...options] : options}
          onValueChange={(v) => change(v === "inherit" ? null : { mode: v as SharingPolicy["mode"], channelIds: [] })}
        />
      </div>
      {value?.mode === "trusted" && (
        <div className="sharing-channels">
          {channels.map((c) => (
            <CheckboxPill
              id={`${uid}-${c.id}`}
              key={c.id}
              checked={value.channelIds.includes(c.id)}
              onCheckedChange={(on) =>
                change({
                  ...value,
                  channelIds: on ? [...value.channelIds, c.id] : value.channelIds.filter((id) => id !== c.id),
                })
              }
            >
              #{c.name}
            </CheckboxPill>
          ))}
        </div>
      )}
    </div>
  );
}
function Editor({ agentId, initial }: { agentId: string; initial: SharingSettings }) {
  const { org } = useOrg(),
    api = useApi(),
    { t } = useTranslation();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"busy" | "error" | "updated" | null>(null);
  const change = (patch: Partial<SharingSettings>) => {
    setStatus(null);
    setDraft({ ...draft, ...patch });
  };
  const save = async (limit: boolean) => {
    setStatus("busy");
    try {
      const result = limit
        ? await api.dataSharing.saveLimit(org.id, agentId, { revision: saved.revision, limit: draft.limit })
        : await api.dataSharing.save(org.id, agentId, {
            revision: saved.revision,
            policy: draft.policy,
            overrides: draft.overrides,
          });
      setSaved(result);
      setDraft(
        limit ? { ...draft, revision: result.revision, limit: result.limit } : { ...result, limit: draft.limit },
      );
      setStatus("updated");
    } catch {
      setStatus("error");
    }
  };
  const title = (key: string) =>
    key === "mcp"
      ? "MCP"
      : key === "apps" || key === "code" || key === "devices" || key === "browsers"
        ? t(`dataSharing.${key}`)
        : key;
  const names = new Map(draft.sources.map((s) => [s.id, title(s.title)]));
  const matching = draft.sources
    .map((s) => ({
      ...s,
      label: [s.parentId ? names.get(s.parentId) : null, names.get(s.id)].filter(Boolean).join(" / "),
    }))
    .filter((s) => s.label.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <div className="sharing-editor">
      {draft.canEdit && (
        <>
          <p className="muted">{t("dataSharing.description")}</p>
          <Rule
            channels={draft.channels}
            label={t("dataSharing.defaultPolicy")}
            value={draft.policy}
            change={(policy) => policy && change({ policy })}
          />
          {!!draft.sources.length && (
            <>
              <Field label={t("dataSharing.sources")} id="sharing-search">
                <Input
                  id="sharing-search"
                  value={search}
                  placeholder={t("dataSharing.search")}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </Field>
              <div className="sharing-tools">
                {!matching.length && t("dataSharing.empty")}
                {matching.map((s) => (
                  <Rule
                    key={s.id}
                    channels={draft.channels}
                    label={s.label}
                    value={draft.overrides[s.id] ?? null}
                    fallback={t("dataSharing.inherit")}
                    change={(rule) => {
                      const overrides = { ...draft.overrides };
                      if (rule) overrides[s.id] = rule;
                      else delete overrides[s.id];
                      change({ overrides });
                    }}
                  />
                ))}
              </div>
            </>
          )}
          <Button
            disabled={status === "busy" || (draft.policy === saved.policy && draft.overrides === saved.overrides)}
            onClick={() => save(false)}
          >
            {t("dataSharing.save")}
          </Button>
        </>
      )}
      {draft.canLimit ? (
        <>
          <Rule
            channels={draft.channels}
            label={t("dataSharing.limit")}
            value={draft.limit}
            fallback={t("dataSharing.noLimit")}
            change={(limit) => change({ limit })}
          />
          <Button disabled={status === "busy" || draft.limit === saved.limit} onClick={() => save(true)}>
            {t("dataSharing.save")}
          </Button>
        </>
      ) : (
        saved.limit && (
          <span>
            {t("dataSharing.limit")} · {t(`dataSharing.${saved.limit.mode}`)}
          </span>
        )
      )}
      {status && status !== "busy" && <span role="status">{t(`dataSharing.${status}`)}</span>}
    </div>
  );
}
export function DataSharing({ agentId }: { agentId: string }) {
  const { org, me } = useOrg(),
    api = useApi(),
    { t } = useTranslation();
  const query = useQuery({
    queryKey: ["sharing", org.id, me.user.id, agentId],
    queryFn: () => api.dataSharing.get(org.id, agentId),
    gcTime: 0,
    enabled: !!api.dataSharing,
  });
  return (
    <Card as="section" id="agp-sec-sharing" className="agp-card agp-sec">
      <h3>{t("dataSharing.title")}</h3>
      {query.isError
        ? t("dataSharing.error")
        : query.data && <Editor key={agentId} agentId={agentId} initial={query.data} />}
    </Card>
  );
}

export function SharingInbox() {
  const { org, me } = useOrg(),
    api = useApi(),
    { t } = useTranslation();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<"error" | "changed" | null>(null);
  const requests = useQuery({
    queryKey: ["private-sharing-previews", org.id, me.user.id],
    gcTime: 0,
    enabled: !!api.dataSharing,
    refetchInterval: 30_000,
    queryFn: () => api.dataSharing.pending(org.id),
  });
  const decide = async (id: string, action: "share" | "dm" | "cancel") => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.dataSharing.decide(org.id, id, action);
      if (result.status === "changed") setError("changed");
      await requests.refetch();
    } catch {
      setError("error");
    } finally {
      setBusy(false);
    }
  };
  if (!requests.data?.length || requests.isError) return null;
  return (
    <section className="sharing-previews">
      {error && <span role="alert">{t(`dataSharing.${error}`)}</span>}
      {requests.data.map((r) => (
        <Card key={r.id} className="sharing-editor">
          <strong>
            {t("dataSharing.preview")} · #{r.channelName}
          </strong>
          <small>
            {t("dataSharing.audience")} · {r.audience.join(", ")}
          </small>
          <pre dir="auto">{r.content}</pre>
          <div className="sharing-channels">
            {(["share", "dm", "cancel"] as const).map((action) => (
              <Button
                size="sm"
                key={action}
                variant={action === "share" ? "default" : "ghost"}
                disabled={busy}
                onClick={() => decide(r.id, action)}
              >
                {t(`dataSharing.${action}`)}
              </Button>
            ))}
          </div>
        </Card>
      ))}
    </section>
  );
}
