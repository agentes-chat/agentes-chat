import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AuthConfig, OrgSummary } from "@agenteschat/client";
import { changelogUrl, docsUrl } from "@agenteschat/i18n/docs";
import { helpRows, phoneFeedbackFacts } from "../../src/features/me/logic";
import { findSettings, prepareSettings, settingsIndex } from "../../src/features/settings/settings-search";

const src = (file: string) => readFileSync(join(import.meta.dir, "..", "..", file), "utf8").replace(/\s+/g, " ");
const server = (more: Partial<AuthConfig>) => more as AuthConfig;
const org = { id: "o", name: "Acme", role: "owner", permissions: ["read"] } as unknown as OrgSummary;

describe("Help on Você", () => {
  test("Contact us and Send feedback only where the server has them; the site's pages always", () => {
    expect(helpRows(undefined)).toEqual(["docs", "news"]);
    expect(
      helpRows(server({ supportChat: { url: "https://chat.example.com", websiteToken: "w" }, feedback: true })),
    ).toEqual(["contact", "docs", "feedback", "news"]);
    expect(helpRows(server({ supportChat: null, feedback: true }))).toEqual(["docs", "feedback", "news"]);
  });

  test("Help sits right under Status, before Workspace, and nothing reaches support at the list's foot", () => {
    const me = src("src/features/me/MeScreen.tsx");
    const status = me.indexOf('t("mobile.me.status")');
    const help = me.indexOf('t("mobile.me.help")');
    const workspace = me.indexOf('<GroupedHeader>{t("mobile.me.workspace")}');
    expect(status).toBeGreaterThan(0);
    expect(help).toBeGreaterThan(status);
    expect(workspace).toBeGreaterThan(help);
    expect(me).not.toContain('"/me/support-chat"');
    expect(me).toContain('pushScreen("/support-chat")');
    expect(me).toContain('pushScreen("/feedback")');
  });

  test("Help center and What's new open the site in the app's language", () => {
    expect(docsUrl("en")).toBe("https://agentes.chat/docs");
    expect(changelogUrl("en")).toBe("https://agentes.chat/changelog");
    expect(changelogUrl("pt-BR")).toBe("https://agentes.chat/pt/atualizacoes");
    expect(changelogUrl("zh-Hans")).toBe("https://agentes.chat/zh/changelog");
    expect(changelogUrl("es")).toBe("https://agentes.chat/es/changelog");
  });

  test("the support chat is a whole-screen sheet that doesn't drag on Android, the feedback a sheet sized to its form", () => {
    const layout = src("app/(app)/_layout.tsx");
    expect(layout).toContain(
      'supportChat: Platform.OS === "android" ? { ...sheet([1]), draggable: false } : sheet([1])',
    );
    expect(layout).toContain('<Sheet.Screen name="support-chat" options={o.supportChat} />');
    expect(layout).toContain('<Sheet.Screen name="feedback" options={auto} />');
  });

  test("the feedback form holds its words and its button while it sends", () => {
    const form = src("src/features/me/FeedbackSheet.tsx");
    expect(form).toContain("editable={!send.isPending}");
    expect(form).toContain("loading={send.isPending}");
    expect(form).toContain('const ready = text.trim() !== "" && !overLimit(text, LIMIT) && !send.isPending;');
  });

  test("a feedback tells what the app knows of the phone, empty values left out", () => {
    const facts = phoneFeedbackFacts({ app: "1.4.0", os: "android 35", language: "en", theme: "dark", zone: "" });
    expect(facts.map(([k]) => k)).toEqual(["App", "System", "Language", "Theme", "Local time"]);
  });

  test("searching settings for help finds Contact us and Send feedback, only where the server has them", () => {
    const t = (key: string) =>
      ({
        "supportChat.open": "Contact us",
        "feedback.open": "Send feedback",
        "mobile.settingsSearch.words.contact": "help, support, contact, question, chat",
        "mobile.settingsSearch.words.feedback": "bug, problem, idea, suggestion, report",
      })[key] ?? key;
    const found = (reach: { contact?: boolean; feedback?: boolean }, q: string) =>
      findSettings(q, prepareSettings(settingsIndex({ org, ...reach }), t)).map((f) => f.entry.id);
    expect(found({ contact: true, feedback: true }, "support")).toContain("contact");
    expect(found({ contact: true, feedback: true }, "bug")).toContain("feedback");
    expect(found({}, "support")).not.toContain("contact");
    expect(found({}, "bug")).not.toContain("feedback");
  });
});
