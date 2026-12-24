import { expect, mock, test } from "bun:test";
import { phone, press, session, settle, show } from "./render";

/** Each sign-in handed over for the locked phone: "" erases the one kept. */
const kept: string[] = [];
mock.module("../src/features/ring-trial/native", () => ({
  ringTrial: {
    setSignIn: async (json: string) => void kept.push(json),
    state: async () => ({ log: "10:00:00.0  app started", pushReady: true, answerAtOnce: false }),
    pushAddress: async () => "00ff",
  },
}));
const { RingTrial } = await import("../src/features/ring-trial/RingTrial");
const { refreshCookie } = await import("../src/lib/auth");
const { serverUrl } = await import("../src/lib/server");

test("a session that can't be read leaves the locked phone's sign-in alone", async () => {
  await show(<RingTrial />);
  session.cookies[serverUrl()] = "session=example";
  await refreshCookie();
  await settle();
  expect(kept.map((k) => JSON.parse(k).cookie)).toEqual(["session=example"]);
  session.user = null;
  session.read();
  await settle(8);
  expect(kept).toHaveLength(1);
});

test("the push address and the log leave by the phone's own share sheet", async () => {
  await show(<RingTrial />);
  await press("Ring trial");
  await press(/^2\. Send push address/);
  await press(/^Send log/);
  expect(phone.opened).toEqual([{ message: "00ff" }, { message: "10:00:00.0  app started" }]);
});
