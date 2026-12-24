import { dragsFiles, takeDrop } from "@agenteschat/ui";
import { type DragEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";

/**
 * Only computer files count. Nested elements enter/leave separately while the pointer stays over the surface.
 * `folder`: the files are what a dropped folder holds, none when it is empty.
 */
export function useFileDrop(onFiles: (files: File[], folder?: boolean) => void, enabled: boolean) {
  const [depth, setDepth] = useState(0);
  // A portal can bubble through React while its DOM is outside this drop surface.
  const hasFiles = (e: DragEvent) =>
    e.target instanceof Node && e.currentTarget.contains(e.target) && dragsFiles(e.dataTransfer);
  const props = enabled
    ? {
        onDragEnter: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setDepth((d) => d + 1);
        },
        onDragOver: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        },
        onDragLeave: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          setDepth((d) => Math.max(0, d - 1));
        },
        onDrop: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          setDepth(0);
          // A nested target (the text composer, for example) may have taken this drop already.
          if (e.defaultPrevented) return;
          e.preventDefault();
          takeDrop(e.dataTransfer, onFiles);
        },
      }
    : {};
  return { over: enabled && depth > 0, props };
}

/** Says why nothing of a dropped folder was taken, when so: it holds nothing, or more than the `room` there is. */
export function useFolderRefused() {
  const { t } = useTranslation();
  const toast = useToast();
  return (count: number, room: number) => {
    if (count > 0 && count <= room) return false;
    toast.show(t(count === 0 ? "files.folderEmpty" : "files.folderFull"), "error");
    return true;
  };
}
