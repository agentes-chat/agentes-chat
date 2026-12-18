import { expect, test } from "bun:test";
import { conversationCopy } from "../src/lib/conversation-copy";

test.each(["en", "es-MX"])("T3 setup identifies the reporting thread and request (%s)", (locale) => {
  const prompt = conversationCopy(locale).t3.prompt("sample", "https://workspace.example/mcp");
  for (const item of [
    "@sample",
    "https://workspace.example/mcp",
    "request_message_id",
    "capabilities.follow_up_replies",
    "reply_to_message",
    "idempotency_key",
  ])
    expect(prompt).toContain(item);
});
