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
import { errorText } from "@agenteschat/client/lib/errors";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, useToast } from "@/ui";
import { useOrgId } from "../shared/hooks";
import { Field } from "./hub/Fields";

function full(value: Agent["reach"]): value is PersonalReachSettings {
  return !!value && [value.channels, value.dms].every((v) => v.mode !== "some" || ("ids" in v && Array.isArray(v.ids)));
}
export function ConversationAccess({ agent }: { agent: Agent }) {
  const { i18n } = useTranslation(),
    copy = conversationCopy(i18n.language);
  const [open, setOpen] = useState(false);
  if (!full(agent.reach)) return null;
  return (
    <>
      <GroupedList>
        <GroupedRow icon="lock" label={copy.title} onPress={() => setOpen(!open)} chevron />
      </GroupedList>
      {open && <Editor key={agent.id} id={agent.id} initial={agent.reach} />}
    </>
  );
}

function Editor({ id, initial }: { id: string; initial: PersonalReachSettings }) {
  const orgId = useOrgId(),
    api = useApi(),
    qc = useQueryClient(),
    toast = useToast();
  const { t, i18n } = useTranslation(),
    copy = conversationCopy(i18n.language);
  const channels = useChannels(orgId),
    dms = useDms(orgId);
  const [draft, setDraft] = useState(initial),
    [saving, setSaving] = useState(false),
    [query, setQuery] = useState("");
  const invalid = [draft.channels, draft.dms].some((v) => v.mode === "some" && (!v.ids.length || v.ids.length > 200));
  const save = async () => {
    if (saving || invalid) return;
    setSaving(true);
    try {
      const result = await api.agents.setReach(orgId, id, draft);
      setDraft(result);
      await Promise.all(
        [keys.agents(orgId), keys.agentDetail(orgId, id)].map((queryKey) => qc.invalidateQueries({ queryKey })),
      );
      toast({ title: t("common.saved") });
    } catch (e) {
      toast({ title: errorText(t, e), icon: "x" });
    } finally {
      setSaving(false);
    }
  };
  const section = (key: keyof PersonalReachSettings) => {
    const dm = key === "dms",
      setting = draft[key];
    const choose = (value: PersonalReachMode) => setDraft({ ...draft, [key]: value });
    const options: PersonalReachMode["mode"][] = ["mention_only", "current_thread", "current_channel", "some", "all"];
    if (initial[key].mode === "mentioned") options.unshift("mentioned");
    const choices = dm
      ? (dms.data ?? []).filter((d) => d.with.type === "person").map((d) => ({ id: d.channelId, name: d.with.name }))
      : (channels.data ?? []).filter((c) => c.isMember || c.visibility === "public");
    return (
      <>
        <GroupedHeader>{dm ? copy.dm : copy.channels}</GroupedHeader>
        <GroupedList>
          {options.map((mode) => (
            <GroupedRow
              key={mode}
              label={
                dm && mode === "current_channel"
                  ? copy.currentDm
                  : dm && mode === "some"
                    ? copy.someDm
                    : dm && mode === "all"
                      ? copy.allDm
                      : copy[mode]
              }
              checked={setting.mode === mode}
              disabled={saving}
              onPress={() => {
                if (setting.mode !== mode) choose(mode === "some" ? { mode, ids: [] } : { mode });
              }}
            />
          ))}
        </GroupedList>
        {setting.mode === "some" && (
          <>
            <GroupedFooter>{copy.selectedHint}</GroupedFooter>
            <Field label={copy.search} value={query} set={setQuery} />
            <GroupedList>
              {choices
                .filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()))
                .map((c) => {
                  const checked = setting.ids.includes(c.id);
                  return (
                    <GroupedRow
                      key={c.id}
                      label={c.name}
                      checked={checked}
                      disabled={saving}
                      onPress={() =>
                        choose({
                          mode: "some",
                          ids: checked ? setting.ids.filter((v) => v !== c.id) : [...setting.ids, c.id],
                        })
                      }
                    />
                  );
                })}
            </GroupedList>
          </>
        )}
      </>
    );
  };
  return (
    <>
      <GroupedFooter>{copy.description}</GroupedFooter>
      {section("channels")}
      {section("dms")}
      <GroupedList>
        <GroupedRow
          label={t("common.save")}
          disabled={saving || invalid || JSON.stringify(draft) === JSON.stringify(initial)}
          onPress={() => void save()}
        />
      </GroupedList>
    </>
  );
}
