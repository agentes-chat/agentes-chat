import type { ArtifactDetail } from "@agenteschat/client";
import { useFileDock } from "../../live-files/talk/FileDock";
import { supportsDocumentTalk } from "../document-preview";
import { useFileText } from "./file-text";
import { WebFile } from "./WebFile";

/** A page: an HTML file, or one an agent made, which is asked for a change in the glass at its foot (ADR 0208). */
export function HtmlFile({ detail }: { detail: ArtifactDetail }) {
  const { content } = detail;
  const made = content.kind === "html" ? content.html : undefined;
  const text = useFileText(detail, made === undefined);
  const talks = supportsDocumentTalk("html", detail);
  const talk = useFileDock(talks ? detail : undefined, { edits: made !== undefined && detail.myAccess !== "view" });
  return (
    <WebFile
      detail={detail}
      html={made ?? text.data}
      failed={text.isError}
      error={text.error}
      onRetry={() => void text.refetch()}
      glass={talks ? (talk.shape ?? talk.rest()) : null}
    />
  );
}
