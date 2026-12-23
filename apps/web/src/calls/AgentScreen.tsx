import type { DesktopViewState } from "@agenteschat/client";
import { useEffect, useRef, useState } from "react";
import { DesktopView } from "@/components/desktop/DesktopView";
import { useOrg } from "@/components/org-context";
import { liveCanvas } from "@/lib/canvas";
import { PersonCursor } from "./PersonCursor";

/**
 * An agent's computer shown in the call when it shares its screen: the computer's own live view, as a browser card
 * shows it (ADR 0058 §7), waking its computer when it sleeps: the agent chose to show it. Who may not watch that
 * computer gets the agent's face back (`onView`). `driving`: this person is in control of it here, so the view takes
 * their pointer and keys, and it stays on the tile through a drop. `by`: whoever is in control from the call, whose
 * cursor the others see in place of the agent's. `onShape`: the screen's width over its height, once it shows and
 * whenever its computer changes it.
 */
export default function AgentScreen({
  agentId,
  name,
  driving,
  by,
  onView,
  onShape,
}: {
  agentId: string;
  name: string;
  driving: boolean;
  by: string | null;
  onView: (state: DesktopViewState) => void;
  onShape: (shape: number) => void;
}) {
  const { me } = useOrg();
  const box = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    // The screen alone: a cover over it has a canvas of its own (its spinner).
    const el = box.current?.querySelector(".dsk-screen");
    if (!live || !el) return;
    // The viewer's canvas has the computer's own size in its attributes; only its style is scaled to the tile.
    const read = () => {
      const canvas = liveCanvas(el);
      if (canvas?.width && canvas.height) onShape(canvas.width / canvas.height);
    };
    read();
    const watch = new MutationObserver(read);
    watch.observe(el, { subtree: true, childList: true, attributeFilter: ["width", "height"] });
    return () => watch.disconnect();
  }, [live, onShape]);
  return (
    <div ref={box} className="call-agent-screen">
      <DesktopView
        tile
        preview={!driving}
        wake
        agentId={agentId}
        name={name}
        computer=""
        // Only its covers read these, and a preview shows none but "opening".
        edition="selfhost"
        machine={null}
        canTakeOver={false}
        cursor={
          by === null ? undefined : by === me.user.id ? null : <PersonCursor key={by} agentId={agentId} userId={by} />
        }
        onView={(state) => {
          setLive(driving || state === "live");
          onView(driving ? "live" : state);
        }}
      />
    </div>
  );
}
