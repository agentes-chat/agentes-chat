import type { Message } from "./types";
export type Ack = { id: string; version: string; read: boolean };
export type Edit = { body: string; attachments: string[]; notify: boolean; version: string };
type History = {
  enabled: boolean;
  versions: {
    version: string;
    body: string | null;
    attachments: string[];
    readers: { userId: string; name: string; deliveredAt: string | null; readAt: string | null }[];
  }[];
};
export interface MessageHistoryApi {
  get(orgId: string, id: string): Promise<History>;
  edit(orgId: string, id: string, input: Edit): Promise<Message>;
  preference(orgId: string, enabled?: boolean): Promise<{ enabled: boolean }>;
  acknowledge(orgId: string, channelId: string, acks: Ack[], userId: string): Promise<void>;
}
