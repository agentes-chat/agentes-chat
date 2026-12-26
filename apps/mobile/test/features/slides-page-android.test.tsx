// Before anything of the app loads: some of it asks once which phone it is on.
await import("../native");
const { Platform } = await import("react-native");
Object.assign(Platform, { OS: "android" });
const { wordsStay } = await import("../slides");

/** Words several people write where the system moves the caret by itself its own way (`slides.tsx`). */
wordsStay();
