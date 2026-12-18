import {
  type Agent,
  keys,
  type PersonalReachMode,
  type PersonalReachSettings,
  useApi,
  useChannels,
  useDms,
} from "@agenteschat/client";
import { conversationCopy } from "@agenteschat/client/lib/conversation-copy";
import { Button, Card, CheckboxPill, Field, Input, Select } from "@agenteschat/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import "./sharing.css";

function Scope({
  value,
  dm,
  legacy,
  change,
}: {
  value: PersonalReachMode;
  dm: boolean;
  legacy: boolean;
  change: (next: PersonalReachMode) => void;
}) {
  const { i18n } = useTranslation();
  const copy = conversationCopy(i18n.language);
  const modes: PersonalReachMode["mode"][] = ["mention_only", "current_thread", "current_channel", "some", "all"];
  if (legacy) modes.unshift("mentioned");
  const labels = dm ? { ...copy, current_channel: copy.currentDm, some: copy.someDm, all: copy.allDm } : copy;
  const label = dm ? copy.dm : copy.channels;
  return (
    <div className="stack-8">
      <div className="sharing-rule">
        <span>{label}</span>
        <Select
          aria-label={label}
          value={value.mode}
          options={modes.map((mode) => ({ value: mode, label: labels[mode] }))}
          onValueChange={(mode) => change(mode === "some" ? { mode, ids: [] } : { mode })}
        />
      </div>
      {value.mode === "some" && <Picker dm={dm} ids={value.ids} update={(ids) => change({ mode: "some", ids })} />}
    </div>
  );
}

function Picker({ dm, ids, update }: { dm: boolean; ids: string[]; update: (ids: string[]) => void }) {
  const { org } = useOrg();
  const { i18n } = useTranslation();
  const copy = conversationCopy(i18n.language);
  const uid = useId();
  const [search, setSearch] = useState("");
  const channels = useChannels(org.id);
  const dms = useDms(org.id);
  const choices = dm
    ? dms.data?.filter((d) => d.with.type === "person").map((d) => ({ id: d.channelId, name: d.with.name }))
    : channels.data?.filter((c) => !c.seenAsAdmin).map((c) => ({ id: c.id, name: `#${c.name}` }));
  const visible = choices?.filter((c) => c.name.toLowerCase().includes(search.trim().toLowerCase()));
  const missing = choices && ids.filter((id) => !choices.some((c) => c.id === id));
  return (
    <>
      <p className="small muted">{copy.selectedHint}</p>
      <Field label={copy.search} id={uid}>
        <Input value={search} onChange={(e) => setSearch(e.target.value)} />
      </Field>
      <div className="sharing-channels">
        {visible?.map((c) => (
          <CheckboxPill
            id={uid + c.id}
            key={c.id}
            checked={ids.includes(c.id)}
            onCheckedChange={(checked) => update(checked ? [...ids, c.id] : ids.filter((id) => id !== c.id))}
          >
            {c.name}
          </CheckboxPill>
        ))}
      </div>
      {missing && missing.length > 0 && (
        <Button size="sm" onClick={() => update(ids.filter((id) => !missing.includes(id)))}>
          {copy.forget} ({missing.length})
        </Button>
      )}
    </>
  );
}

function Editor({ id, initial }: { id: string; initial: PersonalReachSettings }) {
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const { t } = useTranslation();
  const [draft, setDraft] = useState<PersonalReachSettings | null>(null);
  const current = draft ?? initial;
  const save = useMutation({
    mutationFn: (reach: PersonalReachSettings) => api.agents.setReach(org.id, id, reach),
    onSuccess: async (_, sent) => {
      await qc.invalidateQueries({ queryKey: keys.agents(org.id) });
      setDraft((prev) => (prev === sent ? null : prev));
    },
  });
  const invalid = [current.channels, current.dms].some(
    (v) => v.mode === "some" && (!v.ids.length || v.ids.length > 200),
  );
  return (
    <>
      {(["channels", "dms"] as const).map((kind) => (
        <Scope
          key={kind}
          dm={kind === "dms"}
          value={current[kind]}
          legacy={initial[kind].mode === "mentioned"}
          change={(value) => setDraft({ ...current, [kind]: value })}
        />
      ))}
      {save.isError && <p role="alert">{t("common.unknownError")}</p>}
      {draft && (
        <div className="row">
          <Button variant="primary" disabled={invalid || save.isPending} onClick={() => save.mutate(draft)}>
            {t("common.save")}
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => {
              setDraft(null);
              save.reset();
            }}
          >
            {t("common.cancel")}
          </Button>
        </div>
      )}
    </>
  );
}

export function PersonalReachSlot({ agent }: { agent: Agent }) {
  const { i18n } = useTranslation();
  const copy = conversationCopy(i18n.language);
  const reach = agent.reach;
  if (!reach || [reach.channels, reach.dms].some((v) => v.mode === "some" && !("ids" in v))) return null;
  return (
    <Card as="section" id="agp-sec-reach" className="agp-card agp-sec">
      <h3>{copy.title}</h3>
      <p className="small muted">{copy.description}</p>
      <Editor key={agent.id} id={agent.id} initial={reach as PersonalReachSettings} />
    </Card>
  );
}
