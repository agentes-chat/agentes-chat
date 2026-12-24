import ObjectiveC
import XCTest

/// XCTest asks for an app's whole tree, and past some sixty levels the answer is an error ("kAXErrorIllegalArgument"):
/// asked for this many levels, it hands back what stands down to them.
private func readDown(to depth: Int) -> String {
  let ask = NSSelectorFromString("defaultParameters")
  guard let kind = NSClassFromString("XCAXClient_iOS"), let method = class_getInstanceMethod(kind, ask) else {
    return "no client to tell"
  }
  typealias Asks = @convention(c) (AnyObject, Selector) -> NSDictionary?
  let was = unsafeBitCast(method_getImplementation(method), to: Asks.self)
  var said = "nobody asked"
  let now: @convention(block) (AnyObject) -> NSDictionary = { me in
    let all = (was(me, ask) ?? NSDictionary()).mutableCopy() as! NSMutableDictionary
    said = "\(all)"
    all["maxDepth"] = NSNumber(value: depth)
    return all
  }
  method_setImplementation(method, imp_implementationWithBlock(now))
  _ = XCUIApplication(bundleIdentifier: "com.apple.springboard").exists
  return said
}

/// Fingers in one event, each a list of [seconds, x, y]: down at the first, through the others, up at the last. They all
/// start together: XCTest counts each finger's seconds from its own first. A point of [seconds, x, y, 1] lifts the finger
/// and puts it down again there and then.
@MainActor
private func sendFingers(_ fingers: [[[Double]]]) -> String? {
  guard let pathKind = NSClassFromString("XCPointerEventPath"),
    let recordKind = NSClassFromString("XCSynthesizedEventRecord")
  else { return "no such event" }
  typealias Alloc = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
  typealias At = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Unmanaged<AnyObject>
  typealias Move = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Void
  typealias Up = @convention(c) (AnyObject, Selector, Double) -> Void
  typealias Named = @convention(c) (AnyObject, Selector, NSString, Int) -> Unmanaged<AnyObject>
  typealias Add = @convention(c) (AnyObject, Selector, AnyObject) -> Void
  typealias Send = @convention(c) (AnyObject, Selector, UnsafeMutablePointer<Unmanaged<NSError>?>) -> Bool
  typealias Done = @convention(block) (Bool, NSError?) -> Void
  typealias Through = @convention(c) (AnyObject, Selector, AnyObject, @escaping Done) -> Void
  func does<T>(_ kind: AnyClass, _ name: String, _ type: T.Type) -> (T, Selector)? {
    let selector = NSSelectorFromString(name)
    guard let method = class_getInstanceMethod(kind, selector) else { return nil }
    return (unsafeBitCast(method_getImplementation(method), to: type), selector)
  }
  func fresh(_ kind: AnyClass) -> AnyObject? {
    let selector = NSSelectorFromString("alloc")
    guard let method = class_getClassMethod(kind, selector) else { return nil }
    // Its first owner is the init that follows.
    return unsafeBitCast(method_getImplementation(method), to: Alloc.self)(kind, selector).takeUnretainedValue()
  }
  guard let at = does(pathKind, "initForTouchAtPoint:offset:", At.self),
    let move = does(pathKind, "moveToPoint:atOffset:", Move.self),
    let up = does(pathKind, "liftUpAtOffset:", Up.self),
    let named = does(recordKind, "initWithName:interfaceOrientation:", Named.self),
    let add = does(recordKind, "addPointerEventPath:", Add.self),
    let bare = fresh(recordKind)
  else { return "the event has other methods" }
  let down = does(pathKind, "pressDownAtOffset:", Up.self)
  if down == nil && fingers.contains(where: { $0.contains { $0.count > 3 } }) { return "a finger can't press again" }
  // 1: upright.
  let record = named.0(bare, named.1, "walk", 1).takeRetainedValue()
  for finger in fingers {
    guard let first = finger.first, let last = finger.last, finger.allSatisfy({ $0.count >= 3 }), let one = fresh(pathKind)
    else { return "a finger is a list of [seconds, x, y]" }
    let path = at.0(one, at.1, CGPoint(x: first[1], y: first[2]), first[0]).takeRetainedValue()
    var before = first[0]
    for step in finger.dropFirst() {
      if step.count > 3 { up.0(path, up.1, before + 0.001) }
      move.0(path, move.1, CGPoint(x: step[1], y: step[2]), step[0])
      if step.count > 3, let down { down.0(path, down.1, step[0] + 0.001) }
      before = step[0]
    }
    up.0(path, up.1, last[0] + 0.001)
    add.0(record, add.1, path)
  }
  // The device sends it where it can, the event itself elsewhere.
  let device = XCUIDevice.shared
  let hand = NSSelectorFromString("eventSynthesizer")
  if device.responds(to: hand), let sender = device.perform(hand)?.takeUnretainedValue(),
    let kind = object_getClass(sender), let through = does(kind, "synthesizeEvent:completion:", Through.self)
  {
    var ended = false
    var wrong: String?
    let done: Done = { _, error in
      wrong = error.map { "\($0)" }
      ended = true
    }
    through.0(sender, through.1, record, done)
    let until = Date().addingTimeInterval(60)
    while !ended && Date() < until { RunLoop.current.run(until: Date().addingTimeInterval(0.02)) }
    return ended ? wrong : "the event never ended"
  }
  guard let send = does(recordKind, "synthesizeWithError:", Send.self) else { return "no way to send the event" }
  var wrong: Unmanaged<NSError>?
  if send.0(record, send.1, &wrong) { return nil }
  return wrong.map { "\($0.takeUnretainedValue())" } ?? "not sent"
}

/// Events one after the other, with the seconds to wait after each: the next finger lands on what the one before set
/// going. Asked for in commands of their own, a second or more passes between them. Says when each was sent and done.
@MainActor
private func sendEvents(_ events: [[[[Double]]]], _ waits: [Double]) -> (wrong: String?, times: [Double]) {
  var times: [Double] = []
  for (i, event) in events.enumerated() {
    times.append(Date().timeIntervalSince1970)
    if let wrong = sendFingers(event) { return (wrong, times) }
    times.append(Date().timeIntervalSince1970)
    let wait = i < waits.count ? waits[i] : 0
    if wait > 0 { RunLoop.current.run(until: Date().addingTimeInterval(wait)) }
  }
  return (nil, times)
}

/// Touches the app on the Simulator as a person would, one command at a time: walk.py writes `cmd.json`, this does it
/// and answers in `ans.json`. The touches go through the system's own screen, whose app is always still, so an animation
/// of the app never holds them back.
final class Walk: XCTestCase {
  private var said: [String] = []

  /// What went wrong is the answer's, and never the end of the walk.
  override func record(_ issue: XCTIssue) {
    said.append(issue.compactDescription)
  }

  private func num(_ c: [String: Any], _ key: String, _ fallback: Double = 0) -> Double {
    (c[key] as? NSNumber)?.doubleValue ?? fallback
  }

  @MainActor
  private func point(_ host: XCUIApplication, _ c: [String: Any], _ x: String, _ y: String) -> XCUICoordinate {
    host.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
      .withOffset(CGVector(dx: num(c, x), dy: num(c, y)))
  }

  @MainActor
  private func element(_ host: XCUIApplication, _ c: [String: Any]) -> XCUIElement? {
    let label = c["label"] as? String ?? ""
    let how = c["how"] as? String ?? "in"
    let format = how == "is" ? "label == %@" : how == "start" ? "label BEGINSWITH %@" : "label CONTAINS %@"
    let found = host.descendants(matching: .any).matching(NSPredicate(format: format, label))
    let one = found.element(boundBy: (c["index"] as? NSNumber)?.intValue ?? 0)
    return one.waitForExistence(timeout: num(c, "wait", 3)) ? one : nil
  }

  @MainActor
  func testWalk() throws {
    continueAfterFailure = true
    let env = ProcessInfo.processInfo.environment
    let app = XCUIApplication(bundleIdentifier: env["WALK_APP"] ?? "chat.agentes.app")
    let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let dir = URL(fileURLWithPath: env["WALK_DIR"] ?? "/tmp/walk")
    let asked = dir.appendingPathComponent("cmd.json")
    let answer = dir.appendingPathComponent("ans.json")
    try Data("ready".utf8).write(to: dir.appendingPathComponent("ready"))
    var last = 0
    while true {
      guard let data = try? Data(contentsOf: asked),
        let c = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
        let n = (c["n"] as? NSNumber)?.intValue, n != last
      else {
        RunLoop.current.run(until: Date().addingTimeInterval(0.03))
        continue
      }
      last = n
      said = []
      let host = (c["via"] as? String) == "app" ? app : board
      let to = URL(fileURLWithPath: c["to"] as? String ?? "/dev/null")
      var out: [String: Any] = ["n": n, "began": Date().timeIntervalSince1970]
      switch c["op"] as? String ?? "" {
      case "tap": point(host, c, "x", "y").tap()
      case "hold": point(host, c, "x", "y").press(forDuration: num(c, "s", 0.8))
      case "drag":
        point(host, c, "x0", "y0").press(
          forDuration: num(c, "before", 0.04), thenDragTo: point(host, c, "x1", "y1"),
          withVelocity: XCUIGestureVelocity(rawValue: CGFloat(num(c, "speed", 900))),
          thenHoldForDuration: num(c, "after", 0))
      case "touch":
        let events = c["events"] as? [[[[Double]]]] ?? [c["fingers"] as? [[[Double]]] ?? []]
        let sent = sendEvents(events, c["waits"] as? [Double] ?? [])
        out["times"] = sent.times
        if let wrong = sent.wrong { said.append(wrong) }
      case "find":
        if let one = element((c["of"] as? String) == "board" ? board : app, c) {
          let f = one.frame
          let four = [f.minX, f.minY, f.width, f.height].map { Double($0) }
          if four.allSatisfy({ $0.isFinite }) { out["at"] = four }
          out["label"] = one.label
        }
      case "type": app.typeText(c["text"] as? String ?? "")
      case "shot": try? XCUIScreen.main.screenshot().pngRepresentation.write(to: to)
      case "tree":
        let tree = ((c["of"] as? String) == "board" ? board : app).debugDescription
        try? Data(tree.utf8).write(to: to)
      case "home": XCUIDevice.shared.press(.home)
      case "depth": out["was"] = readDown(to: Int(num(c, "max", 60)))
      case "end": return
      default: said.append("no such op")
      }
      out["ended"] = Date().timeIntervalSince1970
      if !said.isEmpty { out["said"] = said }
      let whole = try JSONSerialization.data(withJSONObject: out)
      try whole.write(to: answer, options: .atomic)
    }
  }
}
