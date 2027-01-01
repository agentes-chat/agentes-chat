import {
  type ManagedWorkspaceApp,
  useAppAccountKeys,
  useDisconnectAppAccount,
  useManagedApps,
  useSettled,
  type WorkspaceAppAccount,
} from "@agenteschat/client";
import { errorText, isGone } from "@agenteschat/client/lib/errors";
import {
  ACCOUNT_KEYS_SEARCHED_FROM,
  accountEnding,
  accountIs,
  accountKeyRow,
  accountLine,
  isFilledMany,
  useAppAccount,
} from "@agenteschat/client/lib/workspace-app-accounts";
import { severalWaits } from "@agenteschat/client/lib/workspace-app-accounts-several";
import { isLent, isOwnAccount, useLentApps } from "@agenteschat/client/lib/workspace-app-lending";
import { managedAppNamed } from "@agenteschat/client/lib/workspace-app-manage";
import {
  Button,
  Card,
  EmptyState,
  Icon,
  Notice,
  PageHeader,
  Refreshing,
  SearchField,
  SettingRow,
  SettingRows,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useOpenAppPage } from "@/hooks/useOpenAppPage";
import { usePageTitle } from "@/lib/page-title";
import { softBreaks } from "@/lib/soft-breaks";
import { useToast } from "@/lib/toast";
import { AddSeveral } from "./AddSeveral";
import { ConnectAccount } from "./ConnectAccount";
import { TakeBack } from "./manage/TakeBack";
import { TakeBackAccount } from "./TakeBackAccount";
import "./connect-account.css";

/**
 * Many accounts of one kind that an app keeps by keys of its own (ADR 0408 §7, §8), such as the team's phones or a
 * company's clients at a portal, for whoever looks after the app: those that need reconnecting first, each filled in again
 * here, or signed in to again on the app's page where its own code holds it, or disconnected. `app`: its handle or its id.
 */
export function AccountKeysPage({ app, account: name }: { app: string; account: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const apps = useManagedApps(org.id);
  const managed = apps.data && managedAppNamed(apps.data, app);
  const its = useAppAccount(org.id, managed?.id ?? app, name);
  usePageTitle([name, managed?.name]);
  return (
    <KeysPage
      name={name}
      apps={apps}
      its={its}
      back={
        <Link
          to="/org/$orgId/app-manage/$app"
          params={{ orgId: org.id, app: managed?.handle ?? app }}
          className="ac-back"
        >
          <Icon name="chevronLeft" />
          {managed?.name ?? t("workspaceApps.manage.tabs.reach")}
        </Link>
      }
    >
      {managed && its.account?.many && !its.account.own && (
        <Keys app={managed} standing={managed} account={its.account} />
      )}
    </KeysPage>
  );
}

/**
 * The same of what is a person's own (ADR 0408 §7), from their settings: theirs alone, each taken back here without the
 * rest. `app`: its handle or its id.
 */
export function OwnAccountKeysPage({ app, account: name }: { app: string; account: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const apps = useLentApps(org.id);
  const lent = apps.data?.find(({ app: { id, handle } }) => handle === app || id === app)?.app;
  const its = useAppAccount(org.id, lent?.id ?? app, name);
  const { account } = its;
  usePageTitle([name, lent?.name]);
  const isMine = lent !== undefined && account?.many && isOwnAccount(account);
  return (
    <KeysPage
      name={name}
      isEmpty={Boolean(isMine && !isLent(account))}
      apps={apps}
      its={its}
      back={
        <Link
          to="/org/$orgId/settings/lent/$app"
          params={{ orgId: org.id, app: lent?.handle ?? app }}
          className="ac-back"
        >
          <Icon name="chevronLeft" />
          {lent?.name ?? t("settings.section.lent")}
        </Link>
      }
    >
      {isMine && isLent(account) && <Keys app={lent} account={account} />}
    </KeysPage>
  );
}

type Read = { error: Error | null; refetch: () => unknown };
/** Over the list, the way back; and in its place, why there is none. `isEmpty`: the person took all of theirs back. */
function KeysPage({
  name,
  isEmpty = false,
  apps,
  its,
  back,
  children: list,
}: {
  name: string;
  isEmpty?: boolean;
  apps: Read & { data: unknown };
  its: Read & { account: WorkspaceAppAccount | undefined; isPending: boolean };
  back: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const error = apps.error ?? its.error;
  const isRead = apps.data !== undefined && !its.isPending;
  return (
    <div className="page page--list">
      {back}
      {list || (
        <>
          <PageHeader title={softBreaks(name, "._")} />
          {error && !isGone(error) ? (
            <ErrorState error={error} onRetry={() => void (apps.error ? apps : its).refetch()} />
          ) : error || isRead ? (
            <EmptyState size="page" title={t(isEmpty ? "workspaceApps.accounts.not" : "errors.said.gone")} />
          ) : (
            <LoadingList count={6} avatar={false} />
          )}
        </>
      )}
    </div>
  );
}

/** `standing`: how the app stands, for whoever looks after it and may add several at once. */
function Keys({
  app,
  standing,
  account,
}: {
  app: { id: string; name: string };
  standing?: ManagedWorkspaceApp;
  account: WorkspaceAppAccount;
}) {
  const own = isOwnAccount(account) ? account : null;
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const openPage = useOpenAppPage(org.id, app.id);
  const [typed, setTyped] = useState("");
  const [ending, setEnding] = useState<{ key: string; title: string } | null>(null);
  /** The dialog that is open: one more, one of them anew, or several from a file. */
  const [filling, setFilling] = useState<{ of?: string } | "several" | null>(null);
  const isFilled = isFilledMany(account);
  const takesSeveral = standing !== undefined && account.mayConnect && isFilled && !!account.many?.columns;
  const waits = takesSeveral ? severalWaits(t, standing, { workspace: org.name, locale: i18n.language }) : null;
  const waitsId = useId();
  // The list is asked for once the typing pauses.
  const find = useSettled(typed, 300).trim();
  const list = useAppAccountKeys(org.id, app.id, account, find);
  const disconnect = useDisconnectAppAccount(org.id, app.id);
  const keys = list.data?.pages.flatMap((page) => page.keys) ?? [];
  const searches = typed !== "" || find !== "";
  const search = t("workspaceApps.accounts.findMany");
  const ends = t(own ? "workspaceApps.lending.takeBack" : "workspaceApps.accounts.act.disconnect");
  const act = (what: "reconnect" | "replace" | "disconnect", title: string, onClick: () => void) => {
    const words = what === "disconnect" ? ends : t(`workspaceApps.accounts.act.${what}`);
    return (
      <Button
        size="sm"
        variant={what === "reconnect" ? "primary" : undefined}
        aria-label={`${words}: ${title}`}
        onClick={onClick}
      >
        {words}
      </Button>
    );
  };
  return (
    <>
      <PageHeader
        title={softBreaks(account.account, "._")}
        meta={softBreaks(accountLine(t, app.name, account), "._")}
        actions={
          account.mayConnect &&
          (isFilled ? (
            <>
              {takesSeveral && (
                <Button
                  disabled={waits !== null}
                  aria-describedby={waits === null ? undefined : waitsId}
                  onClick={() => setFilling("several")}
                >
                  {t("workspaceApps.accounts.several.open")}
                </Button>
              )}
              <Button variant="primary" onClick={() => setFilling({})}>
                {t("workspaceApps.accounts.addOne")}
              </Button>
            </>
          ) : (
            <Button onClick={() => openPage(account.held?.at ?? null)}>{t("workspaceApps.accounts.openPage")}</Button>
          ))
        }
      />
      {waits !== null && (
        <Notice icon={standing?.standing.state === "archived" ? "archiveBox" : "pause"}>
          <span id={waitsId}>{waits}</span>
        </Notice>
      )}
      <div className="wa-account__many">
        {(account.many?.total ?? 0) > 0 && (
          <p className="wa-account__count" aria-live="polite">
            {accountIs(t, account)}
          </p>
        )}
        {(searches || (account.many?.total ?? 0) > ACCOUNT_KEYS_SEARCHED_FROM) && (
          <SearchField
            aria-label={search}
            placeholder={search}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onClear={() => setTyped("")}
            clearLabel={t("filters.clearSearch")}
          />
        )}
        {!list.data ? (
          list.error ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : (
            <LoadingList count={6} avatar={false} />
          )
        ) : (
          <Refreshing busy={list.isPlaceholderData} label={t("common.loading")}>
            {keys.length === 0 ? (
              <EmptyState size="inline" title={t(`workspaceApps.accounts.${searches ? "noneFound" : "not"}`)} />
            ) : (
              <Card>
                <SettingRows>
                  {keys.map((one) => {
                    const { title, lines, reconnects } = accountKeyRow(t, i18n.language, one, own !== null);
                    return (
                      <SettingRow
                        key={one.key}
                        fit
                        title={softBreaks(title, "._")}
                        status={lines.map((line, i) => (
                          <Fragment key={line}>
                            {i > 0 && <br />}
                            {softBreaks(line, "._")}
                          </Fragment>
                        ))}
                      >
                        {isFilled
                          ? one.mayConnect &&
                            act(reconnects ? "reconnect" : "replace", title, () => setFilling({ of: one.key }))
                          : reconnects && act("reconnect", title, () => openPage(account.held?.at ?? null))}
                        {one.mayDisconnect && act("disconnect", title, () => setEnding({ key: one.key, title }))}
                      </SettingRow>
                    );
                  })}
                </SettingRows>
              </Card>
            )}
            {list.hasNextPage && (
              <Button
                className="wa-account__more"
                loading={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {t("drive.loadMore")}
              </Button>
            )}
          </Refreshing>
        )}
      </div>
      {filling === "several" ? (
        <AddSeveral app={app} account={account} waits={waits} onClose={() => setFilling(null)} />
      ) : (
        filling && <ConnectAccount app={app} account={account.account} {...filling} onClose={() => setFilling(null)} />
      )}
      {ending && own && <TakeBackAccount app={app} account={own} of={ending} onClose={() => setEnding(null)} />}
      {ending && !own && (
        <TakeBack
          title={softBreaks(t("workspaceApps.accounts.disconnecting", { account: ending.title }), "._")}
          line={accountEnding(t, app.name, "disconnect", account)}
          action={ends}
          pending={disconnect.isPending}
          onConfirm={() =>
            disconnect.mutate(
              { account: account.account, key: ending.key },
              { onSuccess: () => setEnding(null), onError: (error) => toast.show(errorText(t, error), "error") },
            )
          }
          onClose={() => setEnding(null)}
        />
      )}
    </>
  );
}
