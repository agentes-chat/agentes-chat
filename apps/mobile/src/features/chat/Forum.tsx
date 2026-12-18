import type { Channel, Message } from "@agenteschat/client";
import { mayReviseMessage } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  actionLinks,
  type Forum,
  type ForumPatch,
  needsConfirmation,
  safeLink,
  tagTone,
  useForum,
  useForumSave,
} from "@agenteschat/client/lib/forum";
import {
  type Control,
  filterControls,
  type SettingsItem,
  usePostControls,
  usePostDraft,
  useSettingsDraft,
} from "@agenteschat/client/lib/forum-controls";
import { useMessageApproval } from "@agenteschat/client/lib/message-approval";
import { postPreview } from "@agenteschat/client/lib/post-display";
import { useTriage } from "@agenteschat/client/lib/triage";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, ScrollView, StyleSheet, TextInput, View } from "react-native";
import {
  Button,
  EmptyState,
  GroupedList,
  GroupedRow,
  IconButton,
  Locked,
  SearchField,
  Segmented,
  Sheet,
  SheetBar,
  SkeletonList,
  Text,
  useFieldText,
} from "@/ui";
import { router } from "@/ui/navigation";
import { chatHref } from "../links/logic";
import { chooseAction, confirmAction } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useErrorToast, useMeId, useOrgId } from "../shared/hooks";
import { roleIdsOf } from "../shared/owner";
import { useSheet } from "../shared/SheetHost";
import { Choices, ForumControls } from "./ForumChoices";
import { addTags } from "./forum-options";
import { HistorySheet } from "./MessageHistory";
import { useRowDirectory, useRowRoles } from "./row-data";
import { QuickActions } from "./Triage";

export function LayoutChoice({ value, change }: { value: string; change: (v: "chat" | "forum" | "alerts") => void }) {
  const { t } = useTranslation();
  return (
    <Segmented
      wide
      value={value}
      onChange={(v) => change(v === "forum" || v === "alerts" ? v : "chat")}
      items={(["chat", "forum", "alerts"] as const).map((key) => ({ key, label: t(`forum.${key}`) }))}
    />
  );
}
export function LayoutSetting({ channel }: { channel: Channel }) {
  const save = useForumSave(useOrgId(), channel.id);
  const failed = useErrorToast();
  return (
    <Locked when={save.isPending}>
      <LayoutChoice
        value={channel.layout ?? "chat"}
        change={(layout) => save.mutate({ layout }, { onError: failed })}
      />
    </Locked>
  );
}
function External({ label, url }: { label: string; url: string }) {
  const failed = useErrorToast();
  return <Button variant="text" size="sm" wrap label={label} onPress={() => void Linking.openURL(url).catch(failed)} />;
}
export function AgentDecision({ message, viewer }: { message: Message; viewer: string | null }) {
  const { t } = useTranslation();
  const c = useColors();
  const roles = useRowRoles();
  const card = useMessageApproval(useOrgId(), message, viewer, roleIdsOf(useRowDirectory().memberById, viewer));
  if (!card) return null;
  return (
    <View style={[styles.card, { backgroundColor: c.sunken }]}>
      {card.title && <Text variant="cardTitle">{card.title}</Text>}
      {card.approverRoleId && (
        <Text>
          {t("agentHubWeb.approveByRole", {
            role: roles?.find((r) => r.id === card.approverRoleId)?.name ?? card.approverRoleId,
          })}
        </Text>
      )}
      {card.preview && <Text selectable>{card.preview}</Text>}
      <Text accessibilityLiveRegion="polite">{t(`messageApproval.${card.status}`)}</Text>
      {card.error && <Text tone="danger">{errorText(t, card.error)}</Text>}
      {card.decide && (
        <View style={styles.row}>
          <Button
            variant="primary"
            wrap
            label={t("messageApproval.approve")}
            loading={card.pending === "approve"}
            disabled={!!card.pending}
            onPress={() => card.decide?.("approve")}
          />
          <Button
            variant="secondary"
            wrap
            label={t("common.cancel")}
            loading={card.pending === "reject"}
            disabled={!!card.pending}
            onPress={() => card.decide?.("reject")}
          />
        </View>
      )}
    </View>
  );
}
export function ActionLinks({ message }: { message: Message }) {
  return actionLinks(message).map(({ label, url }) => <External key={url} label={label} url={url} />);
}
export function Controls({ items }: { items: Control[] }) {
  const c = useColors();
  const font = useFieldText("body");
  const groups: Control[][] = [];
  for (const item of items) {
    const group = groups[groups.length - 1];
    if (
      !group ||
      item.kind === "heading" ||
      item.kind === "text" ||
      (item.kind === "action" && item.mode === "remove") ||
      group[0]?.kind === "text" ||
      (group[0]?.kind === "action" && group[0].mode === "remove")
    )
      groups.push([item]);
    else group.push(item);
  }
  return groups.map((group, i) => {
    const first = group[0];
    const key = `${first?.kind}-${first?.label}-${i}`;
    if (first?.kind === "text")
      return (
        <View key={key} style={styles.field}>
          <Text variant="label" tone="muted">
            {first.label}
          </Text>
          <TextInput
            accessibilityLabel={first.label}
            value={first.value}
            onChangeText={first.change}
            multiline={first.long}
            style={[font, styles.input, first.long && styles.long, { color: c.ink, backgroundColor: c.chip }]}
          />
        </View>
      );
    if (first?.kind === "action" && first.mode === "remove")
      return <Button key={key} size="sm" variant="text" label={first.label} onPress={first.run} />;
    return <ForumControls key={key} items={group} />;
  });
}
function Item({ item, rule }: { item: SettingsItem; rule: boolean }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(!item.name);
  const c = useColors();
  return (
    <View style={[styles.card, { backgroundColor: c.sunken }]}>
      <GroupedList>
        <GroupedRow
          label={item.name.trim() || t(rule ? "forum.rule" : "forum.template")}
          sub={item.error}
          chevron
          onPress={() => setExpanded(!expanded)}
        />
      </GroupedList>
      {expanded && (
        <>
          <Controls items={item.rows.flat()} />
          {item.conditions && (
            <>
              <Text variant="cardTitle">{t("forum.conditions")}</Text>
              <Controls items={item.conditions} />
              <Text variant="cardTitle">{t("forum.actions")}</Text>
            </>
          )}
          <Controls items={item.entries.flat()} />
          <Button
            variant="secondary"
            label={t(rule ? "forum.addAction" : "forum.addField")}
            disabled={item.entries.length >= (rule ? 8 : 24)}
            onPress={item.add}
          />
          <Button
            variant="text"
            label={`${t("forum.remove")} · ${t(rule ? "forum.rule" : "forum.template")}`}
            onPress={item.remove}
          />
        </>
      )}
    </View>
  );
}
function Settings({
  config,
  input,
  change,
}: {
  config: ReturnType<typeof useSettingsDraft>;
  input: string;
  change: (v: string) => void;
}) {
  const { t } = useTranslation();
  const [section, setSection] = useState("tags");
  const next = addTags(config.tags, input);
  const rule = section === "rules";
  const items = rule ? config.rules : config.templates;
  return (
    <>
      <Segmented
        wide
        items={["tags", "templates", "rules"].map((key) => ({ key, label: t(`forum.${key}`) }))}
        value={section}
        onChange={setSection}
      />
      {section === "tags" ? (
        <>
          <Text variant="subhead" tone="muted">
            {t("forum.tagsHint")}
          </Text>
          <Controls items={[{ kind: "text", label: t("forum.tagList"), long: false, value: input, change }]} />
          <View style={styles.head}>
            <Text variant="label" tone="muted" style={styles.indicators}>
              {config.tags.length} / 128
            </Text>
            <Button
              variant="secondary"
              size="sm"
              label={t("mobile.mention.add")}
              disabled={!next}
              onPress={() => {
                if (next) config.setRaw(next.join(", "));
                change("");
              }}
            />
          </View>
          <Choices
            removable
            items={config.tags.map((label) => ({
              label,
              active: true,
              run: () => config.setRaw(config.tags.filter((x) => x !== label).join(", ")),
            }))}
          />
        </>
      ) : (
        <>
          <Text variant="subhead" tone="muted">
            {t(rule ? "forum.rulesHint" : "forum.templatesHint")}
          </Text>
          {items.map((item) => (
            <Item key={item.id} item={item} rule={rule} />
          ))}
          <Button
            size="sm"
            variant="secondary"
            label={t(rule ? "forum.addRule" : "forum.addTemplate")}
            disabled={items.length >= (rule ? 32 : 20)}
            onPress={rule ? config.addRule : config.addTemplate}
          />
        </>
      )}
      {config.error && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {config.error}
        </Text>
      )}
    </>
  );
}
function Editor({
  f,
  settings,
  close,
  open,
}: {
  f: Forum;
  settings: boolean;
  close: () => void;
  open: (id: string) => void;
}) {
  const { t } = useTranslation();
  const draft = usePostDraft(t, f, (id) => {
    close();
    open(id);
  });
  const [input, change] = useState("");
  const config = useSettingsDraft(t, f, close);
  const form = settings ? config : draft;
  const mutation = settings ? f.save : f.create;
  return (
    <Sheet
      open
      onClose={close}
      detents={[0.92]}
      header={
        <SheetBar
          title={t(settings ? "forum.settings" : "forum.new")}
          onClose={close}
          trailing={
            <Button
              size="sm"
              variant="text"
              label={t(settings ? "common.save" : "forum.publish")}
              loading={mutation.isPending}
              disabled={!form.valid || !!input.trim()}
              onPress={form.submit}
            />
          }
        />
      }
    >
      <Locked when={mutation.isPending} style={styles.stack}>
        {settings ? <Settings config={config} input={input} change={change} /> : <Controls items={draft.controls} />}
      </Locked>
      {mutation.error && <Text tone="danger">{errorText(t, mutation.error)}</Text>}
    </Sheet>
  );
}
type Post = Forum["posts"][number];
/** A post's triage sheet: an alert's too (ADR 0308). */
export function PostOptions({ post, f, close }: { post: Post; f: Forum; close: () => void }) {
  const [page, setPage] = useState("");
  const { t } = useTranslation();
  const { p, m } = post;
  const meId = useMeId();
  const host = useSheet();
  const revision = (editing: boolean) => {
    close();
    host.open(<HistorySheet message={m} editing={editing} />);
  };
  const change = (data: ForumPatch) => {
    const submit = () => f.patch.mutate({ id: m.id, data });
    if (needsConfirmation(p, data))
      confirmAction({
        title: t("forum.confirm"),
        text: p.title,
        action: t("forum.resolve"),
        cancel: t("common.cancel"),
        onConfirm: submit,
      });
    else submit();
  };
  const { selectors, tags, actions, fields, follow, answer } = usePostControls(
    t,
    f,
    useOrgId(),
    m.channelId,
    m.id,
    p,
    change,
  );
  const picker = selectors.find((item) => item.id === page);
  const pickingTags = page === "tags";
  const back = () => setPage("");
  return (
    <Sheet
      detents={[0.92]}
      open
      onClose={close}
      header={
        <SheetBar
          title={picker?.label ?? t(pickingTags ? "forum.tags" : "forum.manage")}
          icon={picker || pickingTags ? "back" : "x"}
          onClose={picker || pickingTags ? back : close}
          trailing={pickingTags ? <Button size="sm" variant="text" label={t("forum.done")} onPress={back} /> : null}
        />
      }
    >
      <Text variant="cardTitle" numberOfLines={2}>
        {p.title}
      </Text>
      <Locked when={f.patch.isPending || follow.isPending} style={styles.stack}>
        {picker ? (
          <Choices
            key={page}
            items={picker.options.map((o) => ({
              label: o.label,
              active: o.value === picker.value,
              run: () => {
                back();
                if (picker.value !== o.value) picker.change(o.value);
              },
            }))}
          />
        ) : pickingTags ? (
          <Choices multi items={tags} />
        ) : (
          <>
            {p.resolvePending && <Text tone="muted">{t("forum.pending")}</Text>}
            <GroupedList>
              <GroupedRow label={t("messageHistory.info")} icon="info" onPress={() => revision(false)} />
              {mayReviseMessage(m, meId) && (
                <GroupedRow label={t("messageHistory.edit")} icon="pen" onPress={() => revision(true)} />
              )}
              {selectors.map((item) => (
                <GroupedRow
                  key={item.id}
                  icon={item.icon}
                  label={item.label}
                  value={item.current}
                  valueTone={item.id === "priority" && item.value === "high" ? "danger" : undefined}
                  chevron
                  onPress={() => setPage(item.id)}
                />
              ))}
              {tags.length > 0 && (
                <GroupedRow
                  label={t("forum.tags")}
                  icon="list"
                  value={p.tags.join(", ") || t("forum.none")}
                  chevron
                  onPress={() => setPage("tags")}
                />
              )}
            </GroupedList>
            <GroupedList>
              {actions.map((action) => (
                <GroupedRow
                  key={action.icon}
                  icon={action.icon}
                  label={action.label}
                  toggle={action.active}
                  onPress={action.run}
                />
              ))}
            </GroupedList>
            {answer && <Text tone="ok">{answer}</Text>}
            <GroupedList>
              {fields.map((field) => (
                <GroupedRow key={field.key} label={field.label} sub={field.value} subLines={0} />
              ))}
            </GroupedList>
          </>
        )}
        {follow.error && <Text tone="danger">{errorText(t, follow.error)}</Text>}
        {f.patch.error && <Text tone="danger">{errorText(t, f.patch.error)}</Text>}
      </Locked>
    </Sheet>
  );
}
export function ForumView({ channel }: { channel: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const f = useForum(useOrgId(), channel);
  const triage = useTriage(t, f, f.posts);
  const [editor, setEditor] = useState<"new" | "settings" | null>(null);
  const [details, setDetails] = useState("");
  const [filters, setFilters] = useState(false);
  const open = (id: string) => router.push(chatHref(channel, id));
  if (f.list.isError || f.settings.isError)
    return (
      <LoadFailed
        onRetry={() => {
          void f.list.refetch();
          void f.settings.refetch();
        }}
      />
    );
  if (f.list.isPending || f.settings.isPending) return <SkeletonList rows={4} />;
  const { fields, chips, clear, search, sort, sorts } = filterControls(t, f);
  const selected = f.posts.find((post) => post.m.id === details);
  const columns = f.columns.map((status) => {
    const posts = f.posts.filter(({ p }) => !status || status === p.status);
    return (
      <View key={status ?? "list"} style={[styles.stack, f.board && styles.lane]}>
        {status && (
          <Text variant="title3">
            {t(`forum.${status}`)} ({posts.length})
          </Text>
        )}
        {!posts.length && <EmptyState title={t("forum.empty")} size="inline" />}
        {posts.map((post) => {
          const { m, p, unread } = post;
          const url = safeLink(p.externalUrl);
          return (
            <View key={m.id} style={[styles.card, { backgroundColor: c.sunken }]}>
              <View style={styles.head}>
                <View style={[styles.row, styles.indicators]}>
                  {m.editedAt && <Text variant="label">{t("messageHistory.edited")}</Text>}
                  {!!m.delivery?.readCount && (
                    <Text variant="label" accessibilityLabel={t("messageHistory.read")}>
                      ✓ {m.delivery.readCount}
                    </Text>
                  )}
                  {unread && <Text variant="label">{t("forum.unread")}</Text>}
                  {p.pinned && <Text variant="label">{t("forum.pinned")}</Text>}

                  {p.priority === "high" && <Text tone="danger">{t("forum.high")}</Text>}
                  {p.tags.map((tag) => (
                    <Text variant="label" key={tag} style={{ color: c[tagTone(tag)] }}>
                      {tag}
                    </Text>
                  ))}
                </View>
                <IconButton
                  icon="more"
                  label={t("forum.manage")}
                  onPress={() => {
                    f.patch.reset();
                    setDetails(m.id);
                  }}
                />
              </View>
              <GroupedList>
                <GroupedRow label={p.title} sub={postPreview(m, 180)} subLines={3} chevron onPress={() => open(m.id)} />
              </GroupedList>
              <QuickActions triage={triage} row={post} />
              <Text tone="muted">
                {t("forum.replies")} ({m.replies?.count ?? 0})
              </Text>
              {p.solutionId && <Text tone="ok">{t("forum.solution")}</Text>}
              {url && <External label={t("forum.external")} url={url} />}
              {p.resolvePending && <Text>{t("forum.pending")}</Text>}
            </View>
          );
        })}
      </View>
    );
  });
  return (
    <>
      <QuickActions triage={triage} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
        <View style={styles.row}>
          <Button
            variant="primary"
            size="sm"
            label={t("forum.new")}
            onPress={() => {
              f.create.reset();
              setEditor("new");
            }}
          />
          <Button
            variant="secondary"
            size="sm"
            label={t("forum.filters") + (chips.length ? ` (${chips.length})` : "")}
            onPress={() => setFilters(true)}
          />
          {f.settings.data.canManage && (
            <IconButton
              icon="pen"
              label={t("forum.settings")}
              onPress={() => {
                f.save.reset();
                setEditor("settings");
              }}
            />
          )}
        </View>
        <Segmented
          wide
          size="page"
          value={f.board ? "board" : "list"}
          onChange={(v) => f.setBoard(v === "board")}
          items={[
            { key: "list", label: t("forum.list"), icon: "list" },
            { key: "board", label: t("forum.board"), icon: "chart" },
          ]}
        />
        <SearchField
          placeholder={t("forum.search")}
          accessibilityLabel={t("forum.search")}
          value={f.filters.search}
          onChangeText={search}
        />
        <Button
          variant="text"
          size="sm"
          label={`${t("forum.sort")} · ${sorts.find((x) => x.value === f.filters.sort)?.label}`}
          onPress={() =>
            chooseAction(
              t("forum.sort"),
              sorts.map((o) => ({ label: o.label, onPress: () => sort(o.value) })),
              t("common.cancel"),
            )
          }
        />
        {chips.length > 0 && (
          <View style={styles.row}>
            {chips.map((chip) => (
              <Button
                size="sm"
                wrap
                key={chip.label}
                variant="secondary"
                label={`${chip.label} ×`}
                onPress={chip.remove}
              />
            ))}
            <Button size="sm" variant="text" label={t("forum.clear")} onPress={clear} />
          </View>
        )}
        {f.save.isSuccess && (
          <Text tone="ok" accessibilityLiveRegion="polite">
            {t("forum.saved")}
          </Text>
        )}
        {f.board ? (
          <ScrollView horizontal contentContainerStyle={styles.board}>
            {columns}
          </ScrollView>
        ) : (
          columns
        )}
        {f.list.hasNextPage && (
          <Button
            variant="secondary"
            loading={f.list.isFetchingNextPage}
            label={t("forum.more")}
            onPress={() => void f.list.fetchNextPage()}
          />
        )}
      </ScrollView>
      {selected && <PostOptions key={selected.m.id} post={selected} f={f} close={() => setDetails("")} />}
      {filters && (
        <Sheet
          open
          detents={[0.9]}
          onClose={() => setFilters(false)}
          header={
            <SheetBar
              title={t("forum.filters")}
              onClose={() => setFilters(false)}
              trailing={<Button variant="text" size="sm" label={t("forum.done")} onPress={() => setFilters(false)} />}
            />
          }
        >
          <Controls items={fields} />
          <Button variant="text" label={t("forum.clear")} disabled={!chips.length} onPress={clear} />
        </Sheet>
      )}
      {editor && <Editor f={f} settings={editor === "settings"} close={() => setEditor(null)} open={open} />}
    </>
  );
}
const styles = StyleSheet.create({
  indicators: { flex: 1 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  page: { padding: 16, gap: 12, paddingBottom: 32 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  card: { gap: 8, padding: 12, borderRadius: 16 },
  stack: { gap: 12 },
  board: { gap: 16 },
  lane: { width: 272 },
  field: { gap: 4 },
  input: { minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12 },
  long: { minHeight: 96, textAlignVertical: "top" },
});
