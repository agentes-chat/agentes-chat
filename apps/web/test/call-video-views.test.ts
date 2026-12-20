import { describe, expect, test } from "bun:test";
import { type CallMedia, createVideoViews } from "@/calls/media";

/** A connection that logs what it shows and stops showing. */
function media(name: string, log: string[]) {
  return {
    attachVideo: (identity: string, source: string) => {
      log.push(`${name} show ${identity} ${source}`);
      return () => log.push(`${name} hide ${identity} ${source}`);
    },
  } as unknown as CallMedia;
}

describe("the tiles' videos", () => {
  test("a tile drawn before the media connected shows once it does, and again on the next connection", () => {
    const log: string[] = [];
    const views = createVideoViews();
    const el = {} as HTMLVideoElement;
    const off = views.attach("u:ana", "camera", el);
    expect(log).toEqual([]);
    views.set(media("first", log));
    views.set(null); // the connection dropped
    views.set(media("second", log)); // a rejoin
    off();
    expect(log).toEqual([
      "first show u:ana camera",
      "first hide u:ana camera",
      "second show u:ana camera",
      "second hide u:ana camera",
    ]);
  });
});
