import ExpoModulesCore
import UIKit

/// Set up as the app launches, before React Native: a call push may be what launched it.
public class RingTrialLifecycle: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    willFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    RingTrial.shared.start()
    return true
  }
}

public class RingTrialModule: Module {
  public func definition() -> ModuleDefinition {
    Name("RingTrial")

    Events("answer", "audio", "end", "mute")

    OnCreate {
      DispatchQueue.main.async {
        RingTrial.shared.send = { [weak self] name, body in self?.sendEvent(name, body) }
        RingTrial.shared.say("JavaScript is up")
      }
    }

    AsyncFunction("state") { () -> [String: Any] in RingTrial.shared.state() }.runOnQueue(.main)
    AsyncFunction("takeAnswer") { () -> [String: String]? in RingTrial.shared.takeAnswer() }.runOnQueue(.main)
    AsyncFunction("pushAddress") { () -> String? in RingTrial.shared.pushAddress() }.runOnQueue(.main)
    AsyncFunction("setSignIn") { (json: String) in RingTrial.shared.setSignIn(json) }.runOnQueue(.main)
    AsyncFunction("ring") { (after: Double) in RingTrial.shared.ringWithoutPush(after: after) }.runOnQueue(.main)
    AsyncFunction("socketRing") { () in RingTrial.shared.report(from: "Socket") }.runOnQueue(.main)
    AsyncFunction("connected") { () in RingTrial.shared.connected() }.runOnQueue(.main)
    AsyncFunction("over") { (why: String) in RingTrial.shared.over(why) }.runOnQueue(.main)
    AsyncFunction("setAnswerAtOnce") { (on: Bool) in RingTrial.shared.answerAtOnce = on }.runOnQueue(.main)
    AsyncFunction("say") { (line: String) in RingTrial.shared.say(line) }.runOnQueue(.main)
    AsyncFunction("clean") { () in RingTrial.shared.clean() }.runOnQueue(.main)
  }
}
