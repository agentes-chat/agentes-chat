import { mock } from "bun:test";
import { disk } from "./disk";

/** The phone's photo library: the person picks these when the app asks for one, or leaves it. */
export const library: { picks: string[] } = { picks: [] };
const picker = await import("expo-image-picker");
mock.module("expo-image-picker", () => ({
  ...picker,
  launchImageLibraryAsync: async () => ({
    canceled: library.picks.length === 0,
    assets: library.picks.map((name) => {
      const uri = `file:///library/${name}`;
      disk.set(uri, new Uint8Array(8));
      return { uri, fileName: name, mimeType: "image/jpeg" };
    }),
  }),
}));
