import { useCustomEmoji } from "@agenteschat/client";
import { CustomEmoji } from "@agenteschat/ui";
import { customEmojiCode } from "@agenteschat/ui/custom-emoji";
import { useOrgIfAny } from "@/components/org-context";

/**
 * `:name:` in a message's words (ADR 0329): the workspace's emoji of that name as its picture, else the words as they
 * were typed (a name it never had, one deleted since, or outside a workspace, where no list is read).
 */
export function Shortcode({ name }: { name: string }) {
  const orgId = useOrgIfAny()?.org.id;
  return orgId ? <WorkspaceShortcode orgId={orgId} name={name} /> : customEmojiCode(name);
}

function WorkspaceShortcode({ orgId, name }: { orgId: string; name: string }) {
  const own = useCustomEmoji(orgId).byName.get(name);
  return own ? <CustomEmoji name={own.name} url={own.url} /> : customEmojiCode(name);
}
