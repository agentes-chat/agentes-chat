import type { Message } from "../api/types";
import { voiceOf } from "./voice";

/** A thread, a task, a file, a mission or a session the message stands for: its words are not a message's. */
const STANDS_FOR = ["threadStart", "missionStart", "taskConversation", "fileConversation", "codeSession"];
/** The server's words, or an answer whose card keeps its own copy of it. */
const NOT_TYPED = ["routine", "routineBrief", "bodyCode", "choiceReply", "blockReply", "answersQuestionId"];

const has = (m: Message, keys: readonly string[]) => keys.some((key) => m.meta?.[key]);

/**
 * Whether `userId` may delete the message, as the server decides it (`mayDelete` and `standsForSomething` in
 * packages/engine/src/message-changes.ts): the same rule, so no app offers what would be refused. The place must be
 * open to them too (a member of it, the workspace not being deleted, the thread not archived), which the screen knows.
 */
export const mayDelete = (m: Message, userId: string): boolean =>
  !m.local && !m.deleted && m.author.type === "person" && m.author.id === userId && !has(m, STANDS_FOR);

/** Whether `userId` may change its words (`editable` there): words they typed, in a place where they may write. */
export const mayEdit = (m: Message, userId: string): boolean =>
  mayDelete(m, userId) &&
  m.body.trim() !== "" &&
  !voiceOf(m.meta) &&
  m.meta?.confidential !== true &&
  !has(m, NOT_TYPED);
