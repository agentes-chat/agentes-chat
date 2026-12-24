import { createRequester, RealtimeConnection, realtimeUrl } from "@agenteschat/client";
import { ringTrial } from "./native";

/**
 * Answer pressed on Apple's screen, joined through the app's own call code by the call's id. Loaded from index.js and
 * free of React: on a locked phone no screen is drawn, and the app's own connection sleeps in the background, so the
 * call gets one of its own.
 */
if (ringTrial) {
  const trial = ringTrial;
  // Required where first used: a launch that answers nothing loads none of the call's code.
  const session = () => require("../calls/session") as typeof import("../calls/session");
  const audio = () => require("../calls/audio-route") as typeof import("../calls/audio-route");
  /** Hung up on Apple's screen while the seat was being asked for: nothing is joined any more. */
  let hungUp = false;

  const answer = async () => {
    const call = await trial.takeAnswer();
    if (!call) return;
    hungUp = false;
    const said = new Set<string>();
    const say = (line: string) => {
      if (!said.has(line)) void trial.say(line);
      said.add(line);
    };
    say("JavaScript has the answer");
    const { callNow, callLeft, joinCall, onCallChange } = session();
    const { appHeaders } = require("@/lib/auth") as typeof import("@/lib/auth");
    const { createSocketFactory } = require("@/lib/socket") as typeof import("@/lib/socket");
    const { callsOver } = require("../calls/routes") as typeof import("../calls/routes");
    const { orgId, callId, channelId, meId, server, cookie } = call;
    const calls = callsOver(createRequester({ baseUrl: server, headers: () => appHeaders(cookie) }), server);
    const realtime = new RealtimeConnection({
      url: realtimeUrl(server, orgId),
      createSocket: createSocketFactory(() => cookie),
      browserFrameSockets: false,
    });
    let why = "failed";
    let off = () => {};
    try {
      await audio().soundBySystem(true);
      // Switched on before JavaScript was there to hear it.
      if (call.audioOn) await audio().systemSound(true);
      realtime.start();
      const join = await calls.token(orgId, callId);
      say("the server gave us the seat");
      if (hungUp) return void (await calls.leave(orgId, callId));
      const over = new Promise<void>((resolve) => {
        off = onCallChange(() => {
          const now = callNow();
          if (now?.callId !== callId) return;
          if (now.mySpeech.speaking) say("this phone's microphone hears a voice");
          if (now.members.some((m) => m.identity !== now.me && m.speaking)) say("the other side's voice arrives");
          if (now.micTrouble) say(`microphone trouble: ${now.micTrouble}`);
          if (now.micBlocked) say("the microphone is not allowed");
          if (now.status !== "ended") return;
          why = now.end ?? "ended";
          resolve();
        });
      });
      await joinCall({ calls, orgId, callId, channelId, meId, join, realtime });
      if (callNow()?.callId === callId && callNow()?.status === "connected") await trial.connected();
      await over;
    } catch (error) {
      say(`could not join: ${(error as { code?: string }).code ?? (error as Error).name}`);
    } finally {
      off();
      await trial.over(why);
      // The room lets go of the sound first: only then is it the app's own again.
      await callLeft();
      realtime.stop();
      await audio().soundBySystem(false);
    }
  };

  trial.addListener("answer", () => void answer());
  trial.addListener("end", () => {
    hungUp = true;
    void session().leaveCall("left");
  });
  trial.addListener("mute", ({ on }) => void session().setMic(!on));
  trial.addListener("audio", ({ on }) => {
    void audio()
      .systemSound(on)
      .then(() => trial.say(on ? "the call library was told the sound is on" : "the call library was told it is off"))
      .catch((error: Error) => trial.say(`the call library refused the sound: ${error.message}`));
  });
  // Pressed before JavaScript was up.
  void answer();
}
