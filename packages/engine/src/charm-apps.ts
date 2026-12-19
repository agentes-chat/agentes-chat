/**
 * The Charm's own apps (ADR 0295, "Apps do Charm"): a stopwatch, a timer, a calorie counter, and the shortcuts it lists
 * first (ADR 0320). What the person says or notes from one reaches the agent as their message from the Charm, with the
 * app's name in `meta.via.app`; the agent reads what the app is for beside it (`charmAppNote`). Nothing of the app's is
 * kept here: what lasts (the day's calories, the expenses) the agent keeps where it keeps what a person asks it to
 * remember, their page of its notebook or a spreadsheet of theirs in the Drive.
 */

/** How an app names itself on the wire: a short lowercase word, as the firmware sends it ("calorias"). */
const APP_NAME = /^[a-z][a-z0-9_-]{0,23}$/;

/** The app a Charm frame names (`talk.start`'s or `note`'s `app`), or null: absent, or not a name an app has. */
export function charmAppOf(value: unknown): string | null {
  return typeof value === "string" && APP_NAME.test(value) ? value : null;
}

/** What the agent is told of each app the Charm has, beside the person's words from it. */
const APP_NOTES: Record<string, string> = {
  calorias:
    "from the Charm's calorie counter (Calorias): they said what they ate. Estimate its calories, add them to today's total and keep the day's running total (date, items, total) on their page of your notebook with `notebook_write`, so the next conversation has it (if you can't write your notebook, count from this conversation and say so). A new day starts at zero. Reply in one short line: what this adds and the day's total",
  cronometro:
    "from the Charm's stopwatch (Cronômetro): a time they measured and noted here. Keep it with what it was for, if they said; reply in one short line",
  temporizador: "from the Charm's timer (Temporizador); reply in one short line",
  relogio: "from the Charm's clock (Relógio); reply in one short line",
  // The shortcuts the Charm lists first (`charm-shortcuts.ts`, ADR 0320): each answer repeats what was understood, so a
  // misheard word shows on the Charm at once.
  gastos:
    'from the Charm\'s "Gastos" shortcut: they said an expense. Add a row to their Drive spreadsheet "Gastos" (date, amount, category, description), making it with `create_spreadsheet` if they have none (find it with `search_files`, write with `edit_spreadsheet`). Pick the category yourself when they don\'t say one. Reply in one short line repeating the amount and the category',
  lista:
    'from the Charm\'s shopping list shortcut (Lista): they said what to buy, or that they bought something. Add each item to their Drive spreadsheet "Lista de compras" (item, who asked, date), making it with `create_spreadsheet` if they have none (find it with `search_files`, write with `edit_spreadsheet`). "Comprei X" marks X as bought instead. Reply in one short line, like "Na lista: X"',
  treino:
    'from the Charm\'s gym log shortcut (Treino): they said a set they did. Add it to their Drive spreadsheet "Treino" (date, exercise, load, reps, sets), making it with `create_spreadsheet` if they have none (find it with `search_files`, write with `edit_spreadsheet`). Reply in one short line repeating the set; when its last sessions repeat the same load and reps, suggest raising the load',
  nota: "from the Charm's note shortcut (Anotar): something to keep. Save it on their page of your notebook with `notebook_write`, with today's date. Reply in one short line, like \"Anotado\", repeating the gist",
  mural:
    "from the Charm's Mural, where the screens you show with `charm_show` stay: what they checked off or unchecked on one of your lists, or where they stopped in a step-by-step. Update what you keep of it (the list on your notebook page, the plan) and reply in one short line; a few words when they only moved through steps",
};

/** What the agent reads of the Charm's app a message came from: what the app is for, and how to answer it. */
export function charmAppNote(app: string): string {
  return APP_NOTES[app] ?? `from the Charm's "${app}" app; reply in one short line`;
}
