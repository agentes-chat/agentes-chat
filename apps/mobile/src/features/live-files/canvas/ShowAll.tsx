import { type CanvasView, shapeBounds } from "@agenteschat/live/canvas";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChipSlot, Icon, PageChip } from "@/ui";
import { clearBox, overlaps, type WBox } from "./camera";
import type { PlaneCamera } from "./plane-camera";
import { useRested } from "./useRested";

/** The way back to what is on a canvas, among its facts, while nothing of it is in sight: the plane has no end. */
export function ShowAll({ camera, view, onPress }: { camera: PlaneCamera; view: CanvasView; onPress: () => void }) {
  const { t } = useTranslation();
  const [shows, setShows] = useState<WBox | null>(null);
  useRested(camera, (at, frame) => setShows(clearBox(at, frame)));
  const lost = useMemo(() => {
    const there = view.list.filter(({ hidden }) => !hidden);
    return shows !== null && there.length > 0 && !there.some((one) => overlaps(shapeBounds(one, view.byId), shows));
  }, [view, shows]);
  return (
    <ChipSlot>
      {lost ? (
        <PageChip
          label={t("live.canvas.zoom.fitAll")}
          leading={(color) => <Icon name="expand" size={18} color={color} />}
          onPress={onPress}
        />
      ) : null}
    </ChipSlot>
  );
}
