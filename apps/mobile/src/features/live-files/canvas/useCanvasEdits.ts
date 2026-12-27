import type { LiveRoom } from "@agenteschat/client";
import { LiveEditError } from "@agenteschat/live";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useAttempt } from "../shared/useAttempt";

const SAYS = {
  not_found: "live.slides.errors.notFound",
  too_many: "live.canvas.errors.tooMany",
  too_large: "live.canvas.errors.tooLarge",
  invalid: "live.canvas.errors.other",
} as const satisfies Record<LiveEditError["code"], string>;

/** Runs an edit of the canvas, and says why one is refused. True once it went. */
export type Edits = (edit: () => void) => boolean;

/** `attempt`, for the letters of one writing. `does`, for everything else: each is one step to undo by itself. */
export function useCanvasEdits(room: LiveRoom | null): { attempt: Edits; does: Edits } {
  const { t } = useTranslation();
  const attempt = useAttempt((error) => t(SAYS[error instanceof LiveEditError ? error.code : "invalid"]));
  const does = useCallback<Edits>(
    (edit) => {
      const went = attempt(edit);
      room?.undo.stopCapturing();
      return went;
    },
    [attempt, room],
  );
  return { attempt, does };
}
