import { expect, test } from "bun:test";
import { parseMarkdown } from "@agenteschat/ui/markdown";
import { postDisplay, postPreview, postSections } from "../src/lib/post-display";

test("incident facts, hypothesis, checks and references remain distinct", () => {
  const body =
    "Observed\nHigh load\n\nAI hypothesis\nUnknown\n\nRisk\nPending\n\nWhat to check\n• Queue\n• Capacity\n\nIncident `abc`\nEvidence `def`";
  const m = { body, meta: { app: {}, alert: {}, forum: {} } };
  const shown = postDisplay(m, body);
  expect(shown).toContain("**📊 Observed**");
  expect(shown).toContain("**💡 AI hypothesis**");
  expect(shown).toContain("🧾 Evidence `def`");
  expect(parseMarkdown(shown).filter((x) => x.type === "rule")).toHaveLength(4);
  expect(m.body).toBe(body);
  expect(postDisplay(m, "redacted")).toBe("redacted");
});
test("linked support cases keep the customer request and next step separate", () => {
  const body = "Solicitud\r\nAyuda\r\n\r\nPróximo paso\r\nRevisar\r\n\r\nRespuesta de Agente\r\nHola";
  const m = { body, meta: { app: {}, forum: { externalId: "example" } } };
  expect(postSections(m).map((s) => s.label)).toEqual(["📩 Solicitud", "🎯 Próximo paso", "💬 Respuesta de Agente"]);
  expect(postPreview(m, 60)).toContain("🎯 Próximo paso · Revisar");
  expect(postDisplay({ body, meta: { forum: {} } }, body)).toBe(body);
  expect(postDisplay({ ...m, body: "Free text" }, "Free text")).toBe("Free text");
});
