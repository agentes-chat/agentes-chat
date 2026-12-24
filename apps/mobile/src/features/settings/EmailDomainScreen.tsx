import {
  ApiError,
  type EmailDomain,
  type EmailDomainRecord,
  useEmailDomain,
  useEmailDomainMutations,
  useWorkspaceEmail,
} from "@agenteschat/client";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { useIsFocused } from "expo-router";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Share, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GroupedFooter,
  GroupedList,
  GroupedRow,
  GroupedTextField,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { type DomainView, domainView, exampleAgent, recordsText } from "../agents/agent-email";
import { Problem } from "../connectors/Problem";
import { useFailed } from "../routines/hooks";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory } from "../shared/hooks";
import { copyText, goBack, successHaptic } from "../shared/parts";
import { confirmAction, Gap, SettingsPage } from "./parts";

/** A domain to type, as an example: nothing on it is anyone's. */
const EXAMPLE = { domain: "agents.example.com", zone: "example.com" };

/**
 * The workspace's own domain for its agents' email (ADR 0333), one step at a time as the web's dialogs: type it, add
 * its records where the domain is managed (copied one by one, all at once, or shared with who manages it), then move
 * the agents to it. The server keeps checking, so the screen may be closed in between.
 */
export function EmailDomainScreen() {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const failed = useFailed();
  const opens = org?.agentMail?.ownDomain === true && can(org, "configure");
  const watch = useIsFocused();
  const query = useEmailDomain(orgId, { enabled: opens, watch });
  const { add, check, use, remove } = useEmailDomainMutations(orgId);
  const agents = useWorkspaceEmail(orgId, opens).data?.agents.length ?? 0;
  const title = t("mobile.agentMail.workspace.domain");
  if (!opens)
    return (
      <SettingsPage title={title}>
        <EmptyState size="page" icon="globe" title={t("common.gone")} />
      </SettingsPage>
    );
  if (query.data === undefined)
    return (
      <SettingsPage title={title}>
        {query.isError ? <LoadFailed onRetry={() => void query.refetch()} /> : <SkeletonList rows={4} />}
      </SettingsPage>
    );
  const domain = query.data;
  const view = domainView(domain);
  const busy = add.isPending || use.isPending || remove.isPending;
  if (!domain) return <AddDomain add={add} />;
  const step = stepOf(t, domain, view);
  // The email provider lost it: what is left of it goes first, and the same name then starts over.
  const startAgain = async () => {
    try {
      if (view === "lost") await remove.mutateAsync();
      await add.mutateAsync(domain.domain);
    } catch (error) {
      failed(error);
    }
  };
  const button =
    view === "records" || view === "broken" ? (
      <Button
        variant="primary"
        wide
        label={t("mobile.agentMail.domain.check")}
        loading={check.isPending}
        onPress={() => check.mutate(undefined, { onError: failed })}
      />
    ) : view === "ready" ? (
      <View style={styles.choice}>
        <Button
          variant="primary"
          wide
          wrap
          label={t("mobile.agentMail.domain.move", { count: agents })}
          loading={use.isPending}
          onPress={() => use.mutate(true, { onSuccess: successHaptic, onError: failed })}
        />
        <Button variant="text" label={t("mobile.agentMail.domain.notNow")} disabled={busy} onPress={goBack} />
      </View>
    ) : view === "expired" || view === "lost" ? (
      <Button
        variant="primary"
        wide
        label={t("mobile.agentMail.domain.startAgain")}
        loading={add.isPending || remove.isPending}
        onPress={() => void startAgain()}
      />
    ) : null;
  const records =
    view === "records"
      ? (domain.records ?? [])
      : view === "broken"
        ? (domain.records ?? []).filter((r) => !r.found && !r.optional)
        : [];
  const askRemove = () =>
    confirmAction({
      title: t("mobile.agentMail.domain.removeTitle", { domain: domain.domain }),
      text: t("mobile.agentMail.domain.removeText"),
      action: t("mobile.agentMail.domain.remove"),
      cancel: t("common.cancel"),
      onConfirm: () => remove.mutate(undefined, { onSuccess: () => goBack(), onError: failed }),
    });
  return (
    <SettingsPage
      title={title}
      locked={busy}
      frozen={settingsFrozen(org, "email")}
      onRefresh={() => query.refetch()}
      {...(button ? { bottom: button } : {})}
    >
      <View style={styles.lead}>
        <Text variant="title3" accessibilityRole="header">
          {step.title}
        </Text>
        <Text variant="body" tone="muted">
          {step.text}
        </Text>
      </View>
      {records.map((r) => (
        <RecordGroup key={`${r.type} ${r.name} ${r.value}`} record={r} />
      ))}
      {records.length > 0 ? <PassOn records={records} /> : null}
      <Gap />
      <GroupedList>
        <GroupedRow label={t("mobile.agentMail.domain.remove")} labelLines={0} danger centered onPress={askRemove} />
      </GroupedList>
    </SettingsPage>
  );
}

/** What the domain is at, and what that means or asks for. */
function stepOf(t: TFunction, d: EmailDomain, view: DomainView) {
  const facts = { domain: d.domain, zone: d.zone };
  switch (view) {
    case "making":
      return { title: t("mobile.agentMail.domain.preparing"), text: t("mobile.agentMail.domain.preparingText") };
    case "records":
      return { title: t("mobile.agentMail.domain.addTitle", facts), text: t("mobile.agentMail.domain.addText", facts) };
    case "ready":
      return { title: t("mobile.agentMail.domain.readyTitle", facts), text: t("mobile.agentMail.domain.readyText") };
    case "moving":
      return {
        title: t("mobile.agentMail.domain.moving", { count: d.moving }),
        text: t("mobile.agentMail.workspace.inUse"),
      };
    case "broken":
      return { title: t("mobile.agentMail.domain.brokenTitle", facts), text: t("mobile.agentMail.domain.brokenText") };
    case "lost":
      return { title: t("mobile.agentMail.domain.lostTitle", facts), text: t("mobile.agentMail.domain.lostText") };
    case "expired":
      return {
        title: t("mobile.agentMail.domain.expiredTitle", facts),
        text: t("mobile.agentMail.domain.expiredText"),
      };
    default:
      return { title: t("mobile.agentMail.domain.readyTitle", facts), text: t("mobile.agentMail.workspace.inUse") };
  }
}

/** The first step: the domain, what an address becomes on it, and the way out when its email already goes elsewhere. */
function AddDomain({ add }: { add: ReturnType<typeof useEmailDomainMutations>["add"] }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const [typed, setTyped] = useState("");
  const name = typed.trim().toLowerCase();
  const example = exampleAgent(dir.agents);
  const suggestion =
    add.error instanceof ApiError && typeof add.error.params?.suggestion === "string"
      ? add.error.params.suggestion
      : null;
  const send = (domain: string) => {
    if (domain && !add.isPending) add.mutate(domain, { onSuccess: successHaptic });
  };
  return (
    <SettingsPage
      title={t("mobile.agentMail.domain.own")}
      locked={add.isPending}
      bottom={
        <Button
          variant="primary"
          wide
          label={t("common.continue")}
          disabled={!name.includes(".")}
          loading={add.isPending}
          onPress={() => send(name)}
        />
      }
    >
      <Gap />
      <GroupedList>
        <GroupedTextField
          label={t("mobile.agentMail.domain.field")}
          stacked
          value={typed}
          onChangeText={(text) => {
            setTyped(text);
            if (add.isError) add.reset();
          }}
          placeholder={EXAMPLE.domain}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          returnKeyType="go"
          onSubmitEditing={() => {
            if (name.includes(".")) send(name);
          }}
        />
      </GroupedList>
      {add.isError ? (
        <View style={styles.refused}>
          <Problem text={errorText(t, add.error)} />
          {suggestion ? (
            <Button
              variant="secondary"
              wide
              wrap
              label={t("mobile.agentMail.domain.use", { domain: suggestion })}
              onPress={() => {
                setTyped(suggestion);
                send(suggestion);
              }}
            />
          ) : null}
        </View>
      ) : (
        <>
          <GroupedFooter>
            {t("mobile.agentMail.domain.example", {
              name: example.name,
              address: `${example.handle}@${name || EXAMPLE.domain}`,
            })}
          </GroupedFooter>
          {/* "Like this one": the example shown, so only while the field holds nothing else. */}
          {name ? null : (
            <GroupedFooter>{t("mobile.agentMail.domain.subdomain", { zone: EXAMPLE.zone })}</GroupedFooter>
          )}
        </>
      )}
    </SettingsPage>
  );
}

/** One record to add: its type and whether it was found, then its name and value, each to copy. */
function RecordGroup({ record: r }: { record: EmailDomainRecord }) {
  const { t } = useTranslation();
  const copy = useCopied();
  return (
    <>
      <Gap />
      <GroupedList>
        <GroupedRow
          label={r.type}
          {...(r.optional ? { sub: t("mobile.agentMail.domain.optional") } : {})}
          value={r.found ? t("mobile.agentMail.domain.found") : t("mobile.agentMail.domain.waiting")}
          {...(r.found ? { valueTone: "ok" as const } : {})}
        />
        <GroupedRow
          label={t("mobile.agentMail.domain.name")}
          sub={r.host}
          subLines={0}
          buttons={[{ icon: "copy", label: t("mobile.agentMail.domain.copyName"), onPress: () => copy(r.host) }]}
        />
        <GroupedRow
          label={t("mobile.agentMail.domain.value")}
          sub={r.value}
          subLines={0}
          buttons={[{ icon: "copy", label: t("mobile.agentMail.domain.copyValue"), onPress: () => copy(r.value) }]}
        />
        {r.priority === null ? null : (
          <GroupedRow label={t("mobile.agentMail.domain.priority")} value={String(r.priority)} />
        )}
      </GroupedList>
      {r.conflict ? (
        <GroupedFooter>
          {r.conflict === "."
            ? t("mobile.agentMail.domain.noMail")
            : t("mobile.agentMail.domain.conflict", { host: r.conflict })}
        </GroupedFooter>
      ) : null}
    </>
  );
}

/** All the records at once: on the clipboard, or to the person who manages the domain. */
function PassOn({ records }: { records: readonly EmailDomainRecord[] }) {
  const { t } = useTranslation();
  const copy = useCopied();
  const text = recordsText(t, records);
  return (
    <>
      <Gap />
      <GroupedList>
        <GroupedRow icon="copy" label={t("mobile.agentMail.domain.copyAll")} onPress={() => copy(text)} />
        <GroupedRow
          icon="share"
          label={t("mobile.agentMail.domain.share")}
          onPress={() => void Share.share({ message: text }).catch(() => undefined)}
        />
      </GroupedList>
    </>
  );
}

function useCopied() {
  const { t } = useTranslation();
  const toast = useToast();
  return (text: string) => void copyText(text, { confirm: () => toast({ title: t("common.copied"), icon: "check" }) });
}

const styles = StyleSheet.create({
  lead: { paddingHorizontal: SPACE[4], paddingTop: SPACE[4], gap: SPACE[1] },
  choice: { gap: SPACE[2] },
  refused: { paddingTop: SPACE[2], gap: SPACE[3] },
});
