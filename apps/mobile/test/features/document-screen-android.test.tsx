import "../native";

// Before anything of the app loads: some of it asks once which phone it is on.
const { Platform } = await import("react-native");
Object.assign(Platform, { OS: "android" });
const { caretsStay } = await import("../document");

/** Writing in a document where the system moves the caret by itself its own way (`document.tsx`). */
caretsStay();
