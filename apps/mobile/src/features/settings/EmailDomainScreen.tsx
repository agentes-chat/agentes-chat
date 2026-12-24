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
import {
  type DomainStage,
  domainLine,
  domainStage,
  domainWasReady,
  missingRecords,
  recordsText,
} from "../agents/agent-email";
import { Problem } from "../connectors/Problem";
import { useFailed } from "../routines/hooks";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory } from "../shared/hooks";
import { copyText, goBack, successHaptic } from "../shared/parts";
import { confirmAction, Gap, SettingsPage } from "./parts";

/** A domain to type, as an example: nothing on it is anyone's. */
const EXAMPLE = "agents.example.com";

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
  const toast = useToast();
  // Those with an address: the ones a ready domain moves.
  const agents = useWorkspaceEmail(orgId, opens).data?.agents.filter((a) => a.address).length ?? 0;
  const home = org?.agentMail?.domain ?? "";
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
  if (!domain) return <AddDomain add={add} />;
  const stage = domainStage(domain);
  const busy = add.isPending || use.isPending || remove.isPending;
  const step = stepOf(t, domain, stage, { home, agents });
  // The email provider lost it: what is left of it goes first, and the same name then starts over.
  const startAgain = async () => {
    try {
      if (stage === "lost") await remove.mutateAsync();
      await add.mutateAsync(domain.domain);
    } catch (error) {
      failed(error);
    }
  };
  const button =
    stage === "records" || stage === "broken" ? (
      <Button
        variant="primary"
        wide
        label={t("mobile.agentMail.domain.check")}
        loading={check.isPending}
        onPress={() =>
          check.mutate(undefined, {
            onError: failed,
            // Ready turns the screen over by itself; still waiting has to answer the press.
            onSuccess: (now) => {
              if (now && now.state === domain.state) toast({ title: domainLine(t, now) });
            },
          })
        }
      />
    ) : stage === "ready" ? (
      <View style={styles.choice}>
        <Button
          variant="primary"
          wide
          wrap
          label={
            agents > 0
              ? t("mobile.agentMail.domain.ready.move", { count: agents })
              : t("mobile.agentMail.domain.ready.moveNone")
          }
          loading={use.isPending}
          onPress={() => use.mutate(true, { onSuccess: successHaptic, onError: failed })}
        />
        <Button variant="text" wide label={t("mobile.agentMail.domain.ready.later")} disabled={busy} onPress={goBack} />
      </View>
    ) : stage === "expired" || stage === "letGo" || stage === "lost" ? (
      <Button
        variant="primary"
        wide
        wrap
        label={t(stage === "lost" ? "mobile.agentMail.domain.lost.again" : "mobile.agentMail.domain.expired.again")}
        loading={add.isPending || remove.isPending}
        onPress={() => void startAgain()}
      />
    ) : null;
  const records =
    stage === "records" ? (domain.records ?? []) : stage === "broken" ? missingRecords(domain.records ?? []) : [];
  const askRemove = () =>
    confirmAction({
      title: t("mobile.agentMail.domain.removeTitle", { domain: domain.domain }),
      text: domain.inUse
        ? t("mobile.agentMail.domain.removeText", { home })
        : t(domainWasReady(domain) ? "mobile.agentMail.domain.removeIdle" : "mobile.agentMail.domain.removeUnused"),
      action: t("mobile.agentMail.domain.remove"),
      cancel: t("common.cancel"),
      onConfirm: () =>
        remove.mutate(undefined, {
          onSuccess: () => {
            goBack();
            toast({ title: t("mobile.agentMail.domain.removed", { domain: domain.domain }) });
          },
          onError: failed,
        }),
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
      {records.length > 0 ? <Records records={records} missing={stage === "broken"} /> : null}
      {records.length > 0 ? <PassOn records={records} /> : null}
      <Gap />
      <GroupedList>
        {stage === "used" ? (
          <GroupedRow
            label={t("mobile.agentMail.domain.used.stop")}
            labelLines={0}
            accent
            centered
            onPress={() =>
              use.mutate(false, {
                onSuccess: () => {
                  goBack();
                  toast({ title: t("mobile.agentMail.domain.used.stopped", { domain: home }) });
                },
                onError: failed,
              })
            }
          />
        ) : null}
        <GroupedRow label={t("mobile.agentMail.domain.remove")} labelLines={0} danger centered onPress={askRemove} />
      </GroupedList>
    </SettingsPage>
  );
}

/** What the domain is at, and what that means or asks for. `home`: the domain every agent has without one. */
function stepOf(t: TFunction, d: EmailDomain, stage: DomainStage, { home, agents }: { home: string; agents: number }) {
  const facts = { domain: d.domain, zone: d.zone, home };
  if (stage === "used")
    return {
      title: d.domain,
      text:
        d.moving > 0
          ? t("mobile.agentMail.domain.used.moving", { ...facts, count: d.moving })
          : t("mobile.agentMail.domain.used.text", facts),
    };
  return {
    title: t(`mobile.agentMail.domain.${stage}.title`, facts),
    text:
      stage === "ready" && agents === 0
        ? t("mobile.agentMail.domain.ready.textNone")
        : t(`mobile.agentMail.domain.${stage}.text`, facts),
  };
}

/** The first step: the domain, what an address becomes on it, and the way out when its email already goes elsewhere. */
function AddDomain({ add }: { add: ReturnType<typeof useEmailDomainMutations>["add"] }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const [typed, setTyped] = useState("");
  const name = typed.trim().toLowerCase();
  const example = dir.agents[0] ?? { name: "Ada", handle: "ada" };
  const suggestion =
    add.error instanceof ApiError && typeof add.error.params?.suggestion === "string"
      ? add.error.params.suggestion
      : null;
  const send = (domain: string) => {
    if (domain && !add.isPending) add.mutate(domain, { onSuccess: successHaptic });
  };
  return (
    <SettingsPage
      title={t("mobile.agentMail.domain.use")}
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
          placeholder={EXAMPLE}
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
              label={t("mobile.agentMail.domain.useSuggestion", { domain: suggestion })}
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
            {t("mobile.agentMail.domain.becomes", {
              name: example.name,
              address: `${example.handle}@${name || EXAMPLE}`,
            })}
          </GroupedFooter>
          <GroupedFooter>{t("mobile.agentMail.domain.subdomain", { example: EXAMPLE })}</GroupedFooter>
        </>
      )}
    </SettingsPage>
  );
}

const recordKey = (r: EmailDomainRecord) => `${r.type} ${r.name} ${r.purpose}`;

/**
 * The records, those still to add first as the screen opens: with most of them found, the one left was the last of five
 * cards. One found while the screen is open keeps its place.
 */
function Records({ records, missing }: { records: readonly EmailDomainRecord[]; missing: boolean }) {
  const [done] = useState(() => new Set(records.filter((r) => r.found && !r.conflict).map(recordKey)));
  const ordered = [...records].sort((a, b) => Number(done.has(recordKey(a))) - Number(done.has(recordKey(b))));
  return ordered.map((r) => <RecordGroup key={recordKey(r)} record={r} missing={missing} />);
}

/** One record to add: its type and whether it was found, then its name and value, each to copy. `missing`: it was there. */
function RecordGroup({ record: r, missing }: { record: EmailDomainRecord; missing: boolean }) {
  const { t } = useTranslation();
  const copy = useCopied();
  const found = r.found && !r.conflict;
  const note =
    r.conflict === "."
      ? t("mobile.agentMail.domain.refuses")
      : r.conflict
        ? t("mobile.agentMail.domain.conflict", { server: r.conflict })
        : r.purpose === "proof"
          ? t("mobile.agentMail.domain.proof")
          : null;
  return (
    <>
      <Gap />
      <GroupedList>
        <GroupedRow
          label={r.type}
          {...(r.optional ? { sub: t("mobile.agentMail.domain.optional") } : {})}
          value={t(`mobile.agentMail.domain.${found ? "found" : missing ? "missing" : "waiting"}`)}
          {...(found ? { valueTone: "ok" as const } : missing ? { valueTone: "amber" as const } : {})}
        />
        <GroupedRow
          label={t("mobile.agentMail.domain.name")}
          sub={r.host}
          subLines={0}
          buttons={[
            {
              icon: "copy",
              label: t("mobile.agentMail.domain.copyName", { name: r.host }),
              onPress: () => copy(r.host),
            },
          ]}
        />
        <GroupedRow
          label={t("mobile.agentMail.domain.value")}
          sub={r.value}
          // A signing key runs to eight lines nobody reads: its button copies it whole.
          subLines={3}
          buttons={[
            {
              icon: "copy",
              label: t("mobile.agentMail.domain.copyValue", { name: r.host }),
              onPress: () => copy(r.value),
            },
          ]}
        />
        {r.priority === null ? null : (
          <GroupedRow label={t("mobile.agentMail.domain.priority", { number: r.priority })} />
        )}
      </GroupedList>
      {note ? <GroupedFooter>{note}</GroupedFooter> : null}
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
