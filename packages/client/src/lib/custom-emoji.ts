import type { TFunction } from "i18next";
import { ApiError } from "../api/http";
import type { CustomEmojiImport } from "../api/types";
import { errorText } from "./errors";

/** The refusals about a workspace's own emoji (ADR 0329) that have words of their own: `customEmoji.errors.<code>`. */
export const CUSTOM_EMOJI_ERRORS = [
  "name_taken",
  "bad_name",
  "type",
  "too_large",
  "too_big",
  "empty",
  "full",
  "not_image",
  "duplicate",
  "alias_target",
  "bad_zip",
  "zip_too_large",
  "zip_too_many_files",
  "unknown_emoji",
] as const;
export type CustomEmojiErrorCode = (typeof CUSTOM_EMOJI_ERRORS)[number];

/** `custom_emoji.too_large` → `too_large`; `reaction.unknown_emoji` → `unknown_emoji`; null for any other code. */
export function customEmojiErrorCode(code: string | undefined): CustomEmojiErrorCode | null {
  const short = code?.replace(/^(custom_emoji|reaction)\./, "");
  return (CUSTOM_EMOJI_ERRORS as readonly string[]).includes(short ?? "") ? (short as CustomEmojiErrorCode) : null;
}

/** A failure about the workspace's emoji in the person's words: ours where there are some, else the usual. */
export function customEmojiErrorText(t: TFunction, error: unknown): string {
  const code = error instanceof ApiError ? customEmojiErrorCode(error.code) : null;
  return code ? t(`customEmoji.errors.${code}`) : errorText(t, error);
}

/** What became of one file of a zip import: "Added", or why it was skipped or failed. */
export function importItemText(t: TFunction, item: CustomEmojiImport["items"][number]): string {
  const code = customEmojiErrorCode(item.code);
  if (item.status === "created" || !code) return t(`customEmoji.status.${item.status}`);
  return t(`customEmoji.errors.${code}`);
}
