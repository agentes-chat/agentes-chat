import { type ArtifactDetail, useApi } from "@agenteschat/client";
import { useQuery } from "@tanstack/react-query";
import { useFontScale } from "@/ui";
import { textLineOf } from "@/ui/Text";
import { LoadFailed } from "../../shared/FirstUse";
import { useOrgId } from "../../shared/hooks";
import { TextBones } from "../../shared/TextBones";
import { fileText } from "../source";

/** The words a file is made of, read once per version. */
export function useFileText(detail: ArtifactDetail, enabled = true) {
  const api = useApi();
  const orgId = useOrgId();
  return useQuery({
    queryKey: ["org", orgId, "artifacts", "text", detail.id, detail.shownVersion] as const,
    queryFn: () => fileText(api, orgId, detail),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Where they will stand, while they come or once they didn't. */
export function TextComing({ text }: { text: ReturnType<typeof useFileText> }) {
  const { height } = textLineOf("body", useFontScale());
  if (text.isError) return <LoadFailed error={text.error} busy={text.isFetching} onRetry={() => void text.refetch()} />;
  return text.data === undefined ? <TextBones line={height} /> : null;
}
