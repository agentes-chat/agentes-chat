// Before anything of the app loads: some of it asks once which phone it is on.
await import("../native");
const { Platform } = await import("react-native");
Object.assign(Platform, { OS: "android" });
const { cellsAreWritten } = await import("../sheet");

/** Words the app changes as one writes them, where the system moves the caret by itself its own way (`sheet.tsx`). */
cellsAreWritten();
