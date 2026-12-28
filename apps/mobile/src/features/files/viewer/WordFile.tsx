import { type ArtifactDetail, useOfficePreview } from "@agenteschat/client";
import { useOrgId } from "../../shared/hooks";
import { useEditAs } from "./useEditAs";
import { WebFile } from "./WebFile";

/** A Word document as the server read it (ADR 0198): clean HTML, drawn apart from the app as an agent's page is. */
export function WordFile({ detail }: { detail: ArtifactDetail }) {
  const preview = useOfficePreview(useOrgId(), detail.id, detail.shownVersion);
  const html = preview.data?.kind === "document" ? preview.data.html : undefined;
  return (
    <WebFile
      detail={detail}
      html={html}
      failed={preview.isError || (preview.data !== undefined && html === undefined)}
      error={preview.error}
      onRetry={() => void preview.refetch()}
      foot={useEditAs(detail, "document")}
    />
  );
}
