import { useLivePeers } from "@agenteschat/client";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DOCK } from "@/ui";
import { footOver } from "@/ui/dock-shape";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { useLatest } from "../../shared/parts";
import { setFollowing, useFollowed } from "../shared/follow";
import { HereIsland } from "../shared/HereIsland";
import { usePeerLook } from "../shared/peers";
import type { LiveDoc } from "../shared/useLiveDoc";
import { presenterOf } from "./logic";
import { slideShowRoute } from "./routes";

/**
 * Who leads the way in a presentation (ADR 0196 §5), over the page's glass: whom this person follows there, to whose
 * slide the page goes, or who presents, to be followed. It hears of everyone by itself, so the page isn't drawn again
 * as they move. `quiet`: the person is writing.
 */
export function Lead({
  live,
  fileId,
  quiet,
  onGo,
}: {
  live: LiveDoc;
  fileId: string;
  quiet: boolean;
  onGo: (slideId: string) => void;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const look = usePeerLook();
  const peers = useLivePeers(live.room);
  const followed = useFollowed(live, fileId, peers);
  const presenter = presenterOf(peers);
  const at = followed?.state.presenting?.slide ?? followed?.state.at?.slide ?? null;
  const go = useLatest(onGo);
  useEffect(() => {
    if (at) go(at);
  }, [at, go]);
  const here = followed
    ? {
        who: followed.user,
        words: t("mobile.live.here.followingName", { name: look(followed.user).name }),
        action: t("mobile.live.here.stop"),
        onAction: () => setFollowing(fileId, null),
      }
    : presenter
      ? {
          who: presenter.user,
          words: t("live.slides.presenting.who", { name: look(presenter.user).name }),
          action: t("live.slides.presenting.follow"),
          onAction: () => router.push(slideShowRoute(fileId, { follow: presenter.clientId })),
        }
      : null;
  return <HereIsland here={quiet ? null : here} bottom={footOver(os, insets.bottom) + DOCK.height + SPACE[3]} />;
}
