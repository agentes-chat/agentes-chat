import type { TFunction } from "i18next";
import { useAllAgents, useCatalog, useCustomServers } from "../api/queries";
import type { Agent, ConnectorDef, PackageCard } from "../api/types";
import { type ConnectedItem, connectedItems } from "./connected";
import { sameServer } from "./custom-tools";
import { connectorName } from "./scopes";

/** Match only the sender's personal accounts. A team connection or a different account on the same
 * host is not proof that the people on the card have authorized these agents. */
export function packageMcpRows(
  t: TFunction,
  card: PackageCard,
  userId: string,
  catalog: ConnectorDef[],
  items: ConnectedItem[],
  agents: Pick<Agent, "id" | "ownerUserId" | "handle">[],
) {
  const installed = card.state === "installed" && card.forUserId === userId;
  return (card.mcps ?? []).map((request) => {
    const def = catalog.find((d) => d.id === request.connector) ?? null;
    // Linear and Sentry may have a native catalog entry. The package requests their MCP server.
    const remote = def?.kind === "remote_mcp" ? def : null;
    const url = remote?.serverUrl ?? request.url;
    const label = def ? connectorName(t, def) : request.label;
    const recipients = request.agents.map((handle) => {
      const id = card.agentIds?.[card.agents.findIndex((agent) => agent.handle === handle)];
      return agents.find((agent) => agent.id === id && agent.ownerUserId === userId);
    });
    const handles = request.agents.map((handle, i) => `@${recipients[i]?.handle ?? handle}`).join(" · ");
    const ids = recipients.flatMap((agent) => (agent ? [agent.id] : []));
    const available = ids.length === request.agents.length && (!request.connector || def?.available);
    const accounts = items.filter((item) => item.ownerUserId === userId && sameServer(item.server?.serverUrl, url));
    const covers = (i: ConnectedItem) =>
      !i.needsReconnect && !i.toolsError && ids.every((id) => i.agentIds.includes(id));
    const item = accounts.find(covers) ?? accounts.find((i) => !i.needsReconnect) ?? accounts[0];
    const ready = installed && ids.length === request.agents.length && !!item && covers(item);
    const action = !installed
      ? null
      : ready
        ? t("actionCard.connected")
        : item?.needsReconnect
          ? t("connectors.detail.reconnect")
          : item
            ? t("agentPackage.access")
            : available
              ? t("actionCard.connect")
              : null;
    return { request, def, remote, label, url, handles, ids, item, action, ready };
  });
}

export type PackageMcpRow = ReturnType<typeof packageMcpRows>[number];

export function usePackageMcps(t: TFunction, orgId: string, userId: string, card: PackageCard) {
  const installed = card.state === "installed" && card.forUserId === userId;
  const catalog = useCatalog();
  const servers = useCustomServers(orgId, installed);
  const agents = useAllAgents(orgId);
  const defs = catalog.data?.connectors ?? [];
  const rows = packageMcpRows(t, card, userId, defs, connectedItems([], servers.data ?? [], defs), agents.data ?? []);
  const queries = installed ? [catalog, servers, agents] : [];
  const error = queries.find((q) => q.isError)?.error;
  const pending =
    queries.some((q) => q.isPending) ||
    (installed && agents.isFetching && rows.some((row) => row.ids.length < row.request.agents.length));
  return {
    rows,
    error,
    pending,
    installed,
    ready: rows.filter((row) => row.ready).length,
    retry: () => Promise.all(queries.map((q) => q.refetch())),
  };
}
