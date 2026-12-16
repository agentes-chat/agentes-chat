import type { Message } from "../api/types";

// Presentation only. Keep source messages intact for copying, search, sync and agent context.
const alertLabels = new Map(
  Object.entries({
    Observed: "📊",
    "Related alerts": "🔗",
    "AI hypothesis": "💡",
    Risk: "⚠️",
    "What to check": "🔎",
    "What happened": "📋",
    Impact: "⚠️",
    "What changed": "🔄",
    Incident: "🚨",
    Action: "🎯",
    When: "🕒",
    "Next steps": "🎯",
    Details: "📋",
    Source: "📡",
    "Affected resources": "📦",
  }),
);
const caseLabels = new Map(
  Object.entries({
    Solicitud: "📩",
    "Próximo paso": "🎯",
    Estado: "📍",
    "Respuesta dada": "💬",
    Resumen: "📝",
    "Mensaje del cliente": "📩",
    "Motivo de escalación": "⚠️",
    Request: "📩",
    "Next step": "🎯",
    Status: "📍",
    Response: "💬",
    Summary: "📝",
    "Customer message": "📩",
  }),
);
type Source = Pick<Message, "meta" | "body">;
export function postSections({ body, meta }: Source) {
  const forum = meta?.forum as { externalId?: unknown } | undefined;
  if (!forum || !meta?.app || (!meta.alert && !forum.externalId)) return [];
  if (body.includes("```") || body.includes("~~~")) return [];
  const labels = meta.alert ? alertLabels : caseLabels;
  const blocks = body.split(/\r?\n(?:[ \t]*\r?\n)+/);
  let matched = false;
  const occurrences = new Map<string, number>();
  const sections = blocks.map((block, i) => {
    const count = occurrences.get(block) ?? 0;
    occurrences.set(block, count + 1);
    const key = JSON.stringify([block, count]);
    const [heading = "", ...lines] = block.split(/\r?\n/);
    const icon =
      labels.get(heading) ?? (!meta.alert && /^Respuesta de [\p{L} ]{1,48}$/u.test(heading) ? "💬" : undefined);
    if (icon && lines.length) {
      matched = true;
      return { key, label: `${icon} ${heading}`, text: lines.join("\n") };
    }
    if (i === blocks.length - 1) {
      if (meta.alert && /^Incident `[^\n]+`/.test(block))
        return {
          key,
          label: "",
          text: block.replace(/^Incident /, "🔖 Incident ").replace(/^Evidence /m, "🧾 Evidence "),
        };
      if (!meta.alert && /Intercom #\d+$/.test(block)) return { key, label: "", text: `👤 ${block}` };
    }
    return { key, label: "", text: block };
  });
  if (!matched) return [];
  const grouped: typeof sections = [];
  for (const section of sections) {
    const previous = grouped.at(-1);
    if (previous && !section.label && !/^(🔖|👤)/u.test(section.text)) previous.text += `\n\n${section.text}`;
    else grouped.push(section);
  }
  return grouped;
}
export function postDisplay(m: Source, body: string) {
  if (!body || body !== m.body) return body;
  const parts = postSections(m);
  if (!parts.length) return body;
  return parts.map(({ label, text }) => (label ? `**${label}**\n\n${text}` : text)).join("\n\n---\n\n");
}
export function postPreview(m: Source, length: number) {
  const sections = postSections(m);
  return (sections.length ? sections.map((s) => [s.label, s.text].filter(Boolean).join(" · ")).join("  •  ") : m.body)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, length);
}
