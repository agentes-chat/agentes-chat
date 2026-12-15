export interface SharingPolicy {
  mode: "private" | "ask" | "trusted" | "anywhere";
  channelIds: string[];
}
export interface SharingSettings {
  revision: number;
  policy: SharingPolicy;
  overrides: Record<string, SharingPolicy>;
  sources: { id: string; title: string; parentId: string | null }[];
  channels: { id: string; name: string }[];
  limit: SharingPolicy | null;
  canEdit: boolean;
  canLimit: boolean;
}
export interface SharingPreview {
  id: string;
  agentId: string;
  channelId: string;
  channelName: string;
  threadId: string | null;
  content: string;
  audience: string[];
  expiresAt: string;
}
export interface DataSharingApi {
  get(orgId: string, agentId: string): Promise<SharingSettings>;
  save(
    orgId: string,
    agentId: string,
    input: Pick<SharingSettings, "revision" | "policy" | "overrides">,
  ): Promise<SharingSettings>;
  saveLimit(
    orgId: string,
    agentId: string,
    input: Pick<SharingSettings, "revision" | "limit">,
  ): Promise<SharingSettings>;
  pending(orgId: string): Promise<SharingPreview[]>;
  decide(
    orgId: string,
    id: string,
    action: "share" | "dm" | "cancel",
  ): Promise<{ status: "shared" | "dm" | "cancelled" | "changed" }>;
}
