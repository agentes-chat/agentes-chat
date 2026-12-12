/**
 * The Charm's own apps (ADR 0295, "Apps do Charm"): a stopwatch, a timer, a calorie counter. What the person says or
 * notes from one reaches the agent as their message from the Charm, with the app's name in `meta.via.app`; the agent
 * reads what the app is for beside it (`charmAppNote`). Nothing of the app's is kept here: what lasts (the day's
 * calories) the agent keeps where it keeps what a person asks it to remember, their page of its notebook.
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
};

/** What the agent reads of the Charm's app a message came from: what the app is for, and how to answer it. */
export function charmAppNote(app: string): string {
  return APP_NOTES[app] ?? `from the Charm's "${app}" app; reply in one short line`;
}
