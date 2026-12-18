import type { RegisteredRouter } from "@tanstack/react-router";
import { isChatPath } from "./start";
import { STORAGE_KEYS, sessionStore } from "./storage";

/**
 * Screens that take over from where the person was: "Criar agente" (its own rail, no sidebar) and a new workspace's
 * onboarding. Cancelling, closing or leaving one goes back to the last page this tab showed outside them
 * (`notePlace`), kept per tab so it outlives a reload or a sign-in in between, else to the given fallback.
 */
export const isFlowPath = (path: string) =>
  /^\/org\/[^/]+\/agents\/new\/?$/.test(path) || /^\/onboarding\/?$/.test(path);

/** Every workspace page shown (`href`: path, search and hash): the last one outside a flow is where its exits go. */
export function notePlace(href: string) {
  const path = href.split(/[?#]/)[0] ?? "";
  const orgId = path.split("/")[2];
  if (orgId && isChatPath(path)) sessionStore.set(`${STORAGE_KEYS.lastConversation}.${orgId}`, path);
  if (path.startsWith("/org/") && !isFlowPath(path)) sessionStore.set(STORAGE_KEYS.flowReturn, href);
}

/** Where a flow's exit goes: the last page shown in `orgId` outside a flow, else `fallback`. */
export function returnPlace(orgId: string, fallback = `/org/${orgId}`): string {
  const href = sessionStore.get(STORAGE_KEYS.flowReturn);
  return href?.startsWith(`/org/${orgId}/`) ? href : fallback;
}

/** Regular sidebar links already push history. Only a direct entry needs a local way back. */
export function toolBackFallback(orgId: string, path: string, canGoBack: boolean) {
  if (canGoBack || !path.startsWith(`/org/${orgId}/`)) return null;
  if (!/^\/org\/[^/]+\/(calendar|dashboards(?:\/[^/]+)?)\/?$/.test(path)) return null;
  const chat = sessionStore.get(`${STORAGE_KEYS.lastConversation}.${orgId}`);
  return chat?.startsWith(`/org/${orgId}/`) && isChatPath(chat) ? chat : `/org/${orgId}/home`;
}

/** Leave Escape to focused controls and open overlays. */
export function canEscapeTool(target: EventTarget | null) {
  return (
    target === document.body &&
    !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], dialog[open]')
  );
}

export function desktopBack(router: RegisteredRouter, fallbackOnly = false) {
  const path = router.state.location.pathname;
  const orgId = path.split("/")[2];
  const href = orgId && toolBackFallback(orgId, path, router.history.canGoBack());
  if (href) void router.navigate({ href, replace: true });
  else if (!fallbackOnly) router.history.back();
}
