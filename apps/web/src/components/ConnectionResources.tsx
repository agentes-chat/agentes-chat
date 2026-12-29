import {
  type ConnectionResource,
  type ConnectionResourceKind,
  type ConnectionResources,
  useConnectionResources,
  useSetConnectionResources,
} from "@agenteschat/client";
import type { ConnectedItem } from "@agenteschat/client/lib/connected";
import {
  nothingToChoose,
  RESOURCE_KINDS,
  resourceLine,
  resourceOn,
  resourcesAfter,
  resourcesCount,
  resourcesFound,
  resourcesSearched,
  resourcesText,
} from "@agenteschat/client/lib/connection-resources";
import { Checkbox, DialogBody, DialogSearchList, SettingRow } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "./connectors.css";

/** "Ad accounts and Pages" among a connection's rows: the choice in words. */
export function ResourcesRow({ item, onOpen }: { item: ConnectedItem; onOpen: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { data } = useConnectionResources(org.id, item.id);
  return (
    <SettingRow title={t("connectorUse.resources.title")} value={resourcesText(t, data) ?? undefined} onOpen={onOpen} />
  );
}

/**
 * Which of the ad accounts and Pages a Meta Ads sign-in shared agents use (ADR 0170): a page of the connection's
 * dialog, which connecting opens by itself. Everything starts checked, and each check is saved at once, with Undo. A
 * kind with one item has nothing to choose, so no check. Who can't change the connection reads the checks.
 */
export function ResourcesPage({ item, editable }: { item: ConnectedItem; editable: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const resources = useConnectionResources(org.id, item.id);
  const save = useSetConnectionResources(org.id, item.id);
  const [query, setQuery] = useState("");
  const { data } = resources;
  if (!data)
    return (
      <DialogBody className="conn-page">
        {resources.isError ? (
          <ErrorState error={resources.error} onRetry={() => void resources.refetch()} />
        ) : (
          <LoadingList count={3} />
        )}
      </DialogBody>
    );
  const check = (kind: ConnectionResourceKind, ids: string[], on: boolean) => {
    const before = data[kind].chosen;
    const chosen = resourcesAfter(data[kind], ids, on);
    save.mutate(
      { [kind]: chosen },
      {
        onSuccess: () =>
          toast.show(
            t("connectorUse.resources.saved", { what: resourcesCount(t, kind, { ...data[kind], chosen }) }),
            "info",
            { label: t("agentPage.undo"), run: () => save.mutate({ [kind]: before }) },
          ),
      },
    );
  };
  const q = query.trim();
  const shared = RESOURCE_KINDS.some((kind) => data[kind].items?.length !== 0);
  const settled = RESOURCE_KINDS.every((kind) => nothingToChoose(data[kind]));
  return (
    <DialogSearchList
      search={resourcesSearched(data)}
      query={query}
      onQueryChange={setQuery}
      searchLabel={t("connectorUse.resources.search")}
      searchPlaceholder={t("connectorUse.resources.search")}
      listLabel={t("connectorUse.resources.title")}
      isEmpty={q !== "" && RESOURCE_KINDS.every((kind) => resourcesFound(data[kind], q).length === 0)}
      emptyText={t("common.noMatch", { q })}
    >
      {shared && !q && (
        <p className="conn-res__note small muted">{t(`connectorUse.resources.${settled ? "nothing" : "help"}`)}</p>
      )}
      {RESOURCE_KINDS.map((kind) => (
        <ResourceGroup
          key={kind}
          kind={kind}
          data={data}
          query={q}
          editable={editable}
          busy={save.isPending}
          onCheck={(ids, on) => check(kind, ids, on)}
          onRetry={() => void resources.refetch()}
        />
      ))}
    </DialogSearchList>
  );
}

/** One kind: how many are on over its rows, drawn as the repositories' picker draws an account's. */
function ResourceGroup({
  kind,
  data,
  query,
  editable,
  busy,
  onCheck,
  onRetry,
}: {
  kind: ConnectionResourceKind;
  data: ConnectionResources;
  query: string;
  editable: boolean;
  busy: boolean;
  onCheck: (ids: string[], on: boolean) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const list = data[kind];
  const shown = resourcesFound(list, query);
  if (query && shown.length === 0) return null;
  const still = nothingToChoose(list);
  const on = shown.filter((r) => resourceOn(list, r.id)).length;
  const off = !editable || busy;
  const name = t(`connectorUse.resources.${kind}`);
  return (
    <section className="agp-repogroup" aria-label={name}>
      <p className="ac-eyebrow">{still || !list.items ? name : resourcesCount(t, kind, list)}</p>
      {!list.items ? (
        <ErrorState message={t("connectorUse.resources.failed")} onRetry={onRetry} />
      ) : list.items.length === 0 ? (
        <p className="conn-res__note small muted">
          {t(kind === "pages" ? "connectorUse.resources.nonePages" : "connectorUse.resources.noneAdAccounts")}
        </p>
      ) : null}
      {editable && shown.length > 1 && (
        <label htmlFor={`res-${kind}-all`} className={editable ? "scope-row" : "scope-row scope-row--fixed"}>
          <Checkbox
            id={`res-${kind}-all`}
            checked={on === shown.length ? true : on > 0 ? "indeterminate" : false}
            disabled={off}
            onCheckedChange={(all) =>
              onCheck(
                shown.map((r) => r.id),
                all,
              )
            }
          />
          <span className="scope-row__text">{t("connectorUse.who.all")}</span>
        </label>
      )}
      {shown.map((r) =>
        still ? (
          <div key={r.id} className="scope-row--fixed">
            <ResourceName resource={r} />
          </div>
        ) : (
          <label key={r.id} htmlFor={`res-${r.id}`} className={editable ? "scope-row" : "scope-row scope-row--fixed"}>
            <Checkbox
              id={`res-${r.id}`}
              checked={resourceOn(list, r.id)}
              disabled={off}
              onCheckedChange={(next) => onCheck([r.id], next)}
            />
            <ResourceName resource={r} />
          </label>
        ),
      )}
    </section>
  );
}

function ResourceName({ resource }: { resource: ConnectionResource }) {
  const { t } = useTranslation();
  return (
    <span className="scope-row__text">
      <b>{resource.name}</b>
      <span className="small muted">{resourceLine(t, resource)}</span>
    </span>
  );
}
