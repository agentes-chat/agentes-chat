import { useRecents } from "@agenteschat/client";
import { targetPath } from "@agenteschat/client/lib/notifications";
import {
  recentDid,
  recentTarget,
  recentWhere,
  toldPlaces,
  wereAt,
  wereAtText,
  withTold,
} from "@agenteschat/client/lib/recents";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { goToTarget } from "@/components/NotificationOpen";
import { useOrg } from "@/components/org-context";
import { landedByStart, landStart } from "@/lib/start";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { useToast } from "@/lib/toast";

/**
 * "Você estava em…" (ADR 0108 §4): the workspace's start (the person's choice) opened it on a page other than Início
 * and not where the person was last, on any device. One toast with Abrir, never twice for a visit on this browser, and
 * none once they moved on before the list came. Once per app open (the shell's mount), never on a move inside it, and
 * never over a page reached any other way (`landedByStart`): a link, a return from a sign-in or a connected app, a
 * reload. The list is no longer followed after.
 */
export function WereAt() {
  const router = useRouter();
  const [active, setActive] = useState(() => landedByStart(router.state.location.pathname));
  // One landing, one look: a later mount on the same page (a workspace switched back to) is no opening.
  useEffect(() => landStart(null), []);
  if (!active) return null;
  return <WereAtWatch onDone={() => setActive(false)} />;
}

function WereAtWatch({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const toast = useToast();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const openedOn = useRef(path);
  const places = useRecents(org.id, true).data;
  useEffect(() => {
    if (!places) return;
    onDone();
    if (path !== openedOn.current || path === `/org/${org.id}/home`) return;
    const told = toldPlaces(storage.get(STORAGE_KEYS.toldPlaces));
    const p = wereAt(places, (p) => targetPath(org.id, recentTarget(p)) === path, told);
    if (!p) return;
    storage.set(STORAGE_KEYS.toldPlaces, withTold(told, p));
    toast.show(
      wereAtText(t, p),
      "neutral",
      { label: t("recents.open"), run: () => goToTarget(navigate, org.id, recentTarget(p)) },
      `${recentWhere(t, p)} · ${recentDid(t, p)}`,
      "clock",
    );
  }, [places, path, org.id, t, toast, navigate, onDone]);
  return null;
}
