import AVFoundation
import CallKit
import PushKit
import Security
import UIKit

/// One ring at a time, on the main queue: a call push (or a button, or the app's own socket) becomes Apple's call
/// screen, the server is asked once a second whether it still rings, and Answer is handed to JavaScript with the call's
/// id. The push carries no id: today's server has no id of a ring to put in it, so whatever arrives while a ring is up is
/// that ring, told to iOS again under the same UUID.
///
/// Every step goes to a log with its time. It holds no token, name, address or word of a conversation.
final class RingTrial: NSObject, PKPushRegistryDelegate, CXProviderDelegate, CXCallObserverDelegate {
  static let shared = RingTrial()

  /// As long as the server lets a call ring.
  private static let ringSeconds = 45.0

  private struct Ring {
    let id = UUID()
    let started = Date()
    var callId: String?
    var channelId: String?
    var answeredAt: Date?
    var answer: CXAnswerCallAction?
    var handedOver = false
    var connected = false
    var checks = 0
    var lastCheck = Date()
  }

  /// Hands an event to JavaScript; nil until its module is made.
  var send: ((String, [String: Any]) -> Void)?

  private var ring: Ring?
  private var rings = 0
  private var timer: DispatchSourceTimer?
  private var asking = false
  private var lastAnswer = ""
  private var audioOn = false
  private var awake = UIBackgroundTaskIdentifier.invalid
  private var registry: PKPushRegistry?
  private var provider: CXProvider?
  private let calls = CXCallObserver()
  private var lines: [String] = []
  private let clock: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "HH:mm:ss.S"
    return f
  }()
  private let web: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.timeoutIntervalForRequest = 5
    c.httpShouldSetCookies = false
    return URLSession(configuration: c)
  }()

  // MARK: Launch

  func start() {
    lines = ((try? String(contentsOf: Self.logFile, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init)
    say("--- app started, iOS \(UIDevice.current.systemVersion), \(place()), \(lock())")

    let config = CXProviderConfiguration()
    config.maximumCallGroups = 1
    config.maximumCallsPerCallGroup = 1
    config.supportsVideo = false
    config.supportedHandleTypes = [.generic]
    let provider = CXProvider(configuration: config)
    provider.setDelegate(self, queue: .main)
    self.provider = provider

    let registry = PKPushRegistry(queue: .main)
    registry.delegate = self
    registry.desiredPushTypes = [.voIP]
    self.registry = registry

    calls.setDelegate(self, queue: .main)
    watch()
  }

  private func watch() {
    let on = { (name: Notification.Name, then: @escaping (Notification) -> Void) in
      _ = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main, using: then)
    }
    on(UIScene.willConnectNotification) { [weak self] _ in self?.say("iOS made the app's screen") }
    on(UIApplication.didBecomeActiveNotification) { [weak self] _ in self?.say("app in front") }
    on(UIApplication.didEnterBackgroundNotification) { [weak self] _ in self?.say("app behind") }
    on(UIApplication.protectedDataWillBecomeUnavailableNotification) { [weak self] _ in self?.say("phone locked") }
    on(UIApplication.protectedDataDidBecomeAvailableNotification) { [weak self] _ in self?.say("phone unlocked") }
    on(AVAudioSession.interruptionNotification) { [weak self] note in
      let began = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue
      self?.say("sound interruption \(began ? "began" : "ended")")
    }
    on(AVAudioSession.routeChangeNotification) { [weak self] _ in
      guard let self, self.ring != nil else { return }
      self.say("sound goes \(self.route())")
    }
  }

  // MARK: Push

  func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
    say("push address ready")
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    say("push address no longer valid")
  }

  func pushRegistry(
    _ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    report(from: "Push", then: completion)
  }

  // The Swift compiler that comes with the first SDK to have it. Reported whatever `mustReport` says: what iOS makes of
  // the same ring told twice is one of the questions.
  #if compiler(>=6.3)
    @available(iOS 26.4, *)
    func pushRegistry(
      _ registry: PKPushRegistry, didReceiveIncomingVoIPPushWith payload: PKPushPayload, metadata: PKVoIPPushMetadata,
      withCompletionHandler completion: @escaping @Sendable () -> Void
    ) {
      report(from: "Push (iOS says a call \(metadata.mustReport ? "must" : "need not") be shown)", then: completion)
    }
  #endif

  func pushAddress() -> String? {
    registry?.pushToken(for: .voIP)?.map { String(format: "%02x", $0) }.joined()
  }

  func ringWithoutPush(after seconds: Double) {
    stayAwake()
    say(seconds > 0 ? "button: ring in \(Int(seconds)) s" : "button: ring now")
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { self.report(from: "Button") }
  }

  // MARK: Ring

  func report(from source: String, then done: (() -> Void)? = nil) {
    let again = ring != nil
    if !again {
      rings += 1
      ring = Ring()
      lastAnswer = ""
      stayAwake()
    }
    guard let id = ring?.id, let provider else {
      done?()
      return
    }
    say(again ? "\(source) again: the same ring told to iOS a second time" : "=== ring \(rings). \(source) arrived, \(place()), \(lock())")
    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: "ring-trial")
    update.localizedCallerName = "Ring trial"
    update.hasVideo = false
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false
    provider.reportNewIncomingCall(with: id, update: update) { error in
      DispatchQueue.main.async {
        if let error {
          self.say("iOS refused the call screen: \(Self.refusal(error))")
          // A refusal is an answer: neither told again nor asked about. The first report's ring stays.
          if !again, self.ring?.id == id { self.forget() }
        } else {
          self.say("iOS shows the call")
        }
        done?()
      }
    }
    if !again { ask() }
  }

  private static func refusal(_ error: Error) -> String {
    let e = error as NSError
    guard e.domain == CXErrorDomainIncomingCall else { return "\(e.domain) \(e.code)" }
    switch e.code {
    case CXErrorCodeIncomingCallError.unentitled.rawValue: return "unentitled"
    case CXErrorCodeIncomingCallError.callUUIDAlreadyExists.rawValue: return "this ring is already there"
    case CXErrorCodeIncomingCallError.filteredByDoNotDisturb.rawValue: return "Do Not Disturb or a Focus"
    case CXErrorCodeIncomingCallError.filteredByBlockList.rawValue: return "blocked caller"
    default: return "code \(e.code)"
    }
  }

  private func finish(_ reason: CXCallEndedReason, _ why: String) {
    guard let ring else { return }
    say("ring over: \(why)")
    provider?.reportCall(with: ring.id, endedAt: nil, reason: reason)
    forget()
  }

  private func forget() {
    timer?.cancel()
    timer = nil
    ring = nil
    letSleep()
  }

  // MARK: Asking the server

  private func ask() {
    timer?.cancel()
    let next = DispatchSource.makeTimerSource(queue: .main)
    next.schedule(deadline: .now(), repeating: 1)
    next.setEventHandler { [weak self] in self?.tick() }
    timer = next
    next.resume()
  }

  private func tick() {
    guard var now = ring else { return }
    let gap = Date().timeIntervalSince(now.lastCheck)
    if gap > 2.5 { say(String(format: "the app was asleep for %.0f s", gap)) }
    now.lastCheck = Date()
    now.checks += 1
    ring = now
    if now.checks % 10 == 0 { say("still awake after \(now.checks) checks, \(timeLeft())") }

    if let answered = now.answeredAt {
      if now.callId != nil {
        timer?.cancel()
        timer = nil
      } else if Date().timeIntervalSince(answered) > 10 {
        now.answer?.fail()
        finish(.failed, "answered, but the server shows no call ringing this person")
      } else {
        read()
      }
      return
    }
    if Date().timeIntervalSince(now.started) >= Self.ringSeconds {
      return finish(.unanswered, "nobody touched it for \(Int(Self.ringSeconds)) s")
    }
    read()
  }

  private struct Call: Decodable {
    struct Person: Decodable {
      let kind: String
      let id: String
      let state: String
    }
    let id: String
    let channelId: String
    let state: String
    let participants: [Person]
  }

  /// Which call rings this person (`GET .../calls/live`), then how it goes (`GET .../calls/{callId}`).
  private func read() {
    guard !asking, let ring, let signIn = signIn() else { return }
    asking = true
    let callId = ring.callId
    let sent = Date()
    web.dataTask(with: request(signIn, "calls/\(callId ?? "live")")) { data, response, error in
      DispatchQueue.main.async {
        self.asking = false
        guard self.ring?.id == ring.id else { return }
        let took = String(format: "%.1f s", Date().timeIntervalSince(sent))
        guard let status = (response as? HTTPURLResponse)?.statusCode, let data else {
          return self.sayOnce("the server can't be reached (\((error as NSError?)?.code ?? 0))")
        }
        if callId != nil, status == 404 { return self.settle("ended", took) }
        guard status == 200 else { return self.sayOnce("the server answered \(status)") }
        if callId != nil {
          guard let call = try? JSONDecoder().decode(Call.self, from: data) else { return self.sayOnce("unreadable answer") }
          return self.settle(call.state == "live" ? Self.mine(call, signIn) ?? "ended" : "ended", took)
        }
        guard let live = try? JSONDecoder().decode([Call].self, from: data) else { return self.sayOnce("unreadable answer") }
        guard let call = live.first(where: { Self.mine($0, signIn) == "ringing" }) else {
          return self.sayOnce("the server shows no call ringing this person yet (\(took))")
        }
        self.sayOnce("the server says a call rings this person (\(took))")
        self.ring?.callId = call.id
        self.ring?.channelId = call.channelId
        self.offerAnswer()
      }
    }.resume()
  }

  private static func mine(_ call: Call, _ signIn: [String: String]) -> String? {
    call.participants.first { $0.kind == "person" && $0.id == signIn["meId"] }?.state
  }

  private func settle(_ state: String, _ took: String) {
    // Answered here: the server's "answered" is this phone.
    guard ring?.answeredAt == nil else { return }
    switch state {
    case "ringing": break
    case "joining", "in": finish(.answeredElsewhere, "answered on another device (\(took))")
    case "declined": finish(.declinedElsewhere, "declined on another device (\(took))")
    case "missed": finish(.unanswered, "the server gave up waiting (\(took))")
    default: finish(.remoteEnded, "the caller hung up (\(took))")
    }
  }

  private func request(_ signIn: [String: String], _ path: String) -> URLRequest {
    var r = URLRequest(url: URL(string: "\(signIn["server"] ?? "")/api/app/organizations/\(signIn["orgId"] ?? "")/\(path)")!)
    r.setValue("mobile", forHTTPHeaderField: "X-Agentes-Client")
    r.setValue(signIn["version"], forHTTPHeaderField: "X-Agentes-App-Version")
    r.setValue(signIn["cookie"], forHTTPHeaderField: "Cookie")
    r.setValue("application/json", forHTTPHeaderField: "Accept")
    return r
  }

  // MARK: What the person does on Apple's screen

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard ring?.id == action.callUUID else { return action.fail() }
    say(String(format: "Answer pressed, %@, %@, iOS waits %.0f s for us", place(), lock(), action.timeoutDate.timeIntervalSinceNow))
    ring?.answeredAt = Date()
    // Only made ready: switched on by iOS alone.
    do { try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: []) } catch {
      say("the sound could not be made ready (\((error as NSError).code))")
    }
    if answerAtOnce {
      say("told iOS at once: answered")
      action.fulfill()
    } else {
      ring?.answer = action
    }
    offerAnswer()
  }

  /// The answer waits here until JavaScript is up and takes it.
  private func offerAnswer() {
    guard let ring, ring.answeredAt != nil, ring.callId != nil, !ring.handedOver else { return }
    if send == nil { say("waiting for JavaScript") }
    send?("answer", [:])
  }

  func takeAnswer() -> [String: String]? {
    guard let now = ring, now.answeredAt != nil, let callId = now.callId, !now.handedOver, var answer = signIn() else { return nil }
    ring?.handedOver = true
    answer["callId"] = callId
    answer["channelId"] = now.channelId
    answer["audioOn"] = audioOn ? "1" : ""
    return answer
  }

  func connected() {
    guard ring != nil, ring?.connected == false else { return }
    ring?.connected = true
    if let action = ring?.answer {
      ring?.answer = nil
      say("connected, told iOS: answered")
      action.fulfill()
    } else {
      say("connected")
    }
    letSleep()
  }

  func over(_ why: String) {
    guard let now = ring, now.answeredAt != nil else { return }
    now.answer?.fail()
    finish(why == "failed" ? .failed : .remoteEnded, "the app's call ended (\(why))")
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    action.fulfill()
    guard let now = ring, now.id == action.callUUID else { return }
    if now.answeredAt != nil {
      say("Hang up pressed")
      now.answer?.fail()
      forget()
      send?("end", [:])
      return
    }
    say("Decline pressed, \(lock())")
    forget()
    if let callId = now.callId, let signIn = signIn() {
      stayAwake()
      decline(callId, signIn, until: now.started.addingTimeInterval(Self.ringSeconds))
    } else {
      say("no call known to decline")
    }
  }

  private func decline(_ callId: String, _ signIn: [String: String], until end: Date) {
    var r = request(signIn, "calls/\(callId)/decline")
    r.httpMethod = "POST"
    r.setValue("application/json", forHTTPHeaderField: "Content-Type")
    r.httpBody = Data("{}".utf8)
    web.dataTask(with: r) { _, response, _ in
      DispatchQueue.main.async {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        self.say("decline sent, the server answered \(status)")
        if (200..<500).contains(status) || Date() > end { return self.ring == nil ? self.letSleep() : () }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.decline(callId, signIn, until: end) }
      }
    }.resume()
  }

  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    say("Mute pressed: \(action.isMuted ? "on" : "off")")
    send?("mute", ["on": action.isMuted])
    action.fulfill()
  }

  func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
    say("iOS stopped waiting for us (\(type(of: action)))")
    guard let now = ring, now.id == (action as? CXAnswerCallAction)?.callUUID, !now.connected else { return }
    // Forgotten, or the next push would pass for this same ring. JavaScript may still be joining: it leaves.
    finish(.failed, "iOS stopped waiting for the answer")
    send?("end", [:])
  }

  func providerDidReset(_ provider: CXProvider) {
    say("iOS reset all calls")
    guard ring != nil else { return }
    forget()
    send?("end", [:])
  }

  func provider(_ provider: CXProvider, didActivate session: AVAudioSession) {
    audioOn = true
    say("iOS switched the sound on, \(route())")
    send?("audio", ["on": true])
  }

  func provider(_ provider: CXProvider, didDeactivate session: AVAudioSession) {
    audioOn = false
    say("iOS switched the sound off")
    send?("audio", ["on": false])
  }

  func callObserver(_ observer: CXCallObserver, callChanged call: CXCall) {
    guard call.uuid != ring?.id else { return }
    // Our own ring's last word comes after it was forgotten; any other is the phone's or another app's.
    if call.hasEnded { return say("a call ended (ours or another)") }
    say("another call on this phone: \(call.hasConnected ? "talking" : call.isOutgoing ? "dialing" : "ringing")")
  }

  // MARK: Staying awake

  private func stayAwake() {
    guard awake == .invalid else { return }
    awake = UIApplication.shared.beginBackgroundTask(withName: "ring") { [weak self] in
      self?.say("iOS wants the app asleep now")
      self?.letSleep()
    }
  }

  private func letSleep() {
    guard awake != .invalid else { return }
    UIApplication.shared.endBackgroundTask(awake)
    awake = .invalid
  }

  private func timeLeft() -> String {
    let left = UIApplication.shared.backgroundTimeRemaining
    return left > 100_000 ? "no limit from iOS" : String(format: "%.0f s left from iOS", left)
  }

  // MARK: The sign-in, readable while the phone is locked

  private static let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "ring-trial"]

  func setSignIn(_ json: String) {
    SecItemDelete(Self.item as CFDictionary)
    if json.isEmpty { return }
    var add = Self.item
    add[kSecValueData as String] = Data(json.utf8)
    add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(add as CFDictionary, nil)
    say(status == errSecSuccess ? "sign-in kept for a locked phone" : "the sign-in could not be kept (\(status))")
  }

  private func signIn() -> [String: String]? {
    var query = Self.item
    query[kSecReturnData as String] = true
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecSuccess, let data = found as? Data, let read = try? JSONDecoder().decode([String: String].self, from: data) {
      return read
    }
    sayOnce(
      status == errSecInteractionNotAllowed
        ? "the sign-in can't be read: not unlocked since the phone was restarted"
        : status == errSecItemNotFound ? "nobody is signed in" : "the sign-in can't be read (\(status))")
    return nil
  }

  var answerAtOnce: Bool {
    get { UserDefaults.standard.bool(forKey: "ring-trial-at-once") }
    set {
      UserDefaults.standard.set(newValue, forKey: "ring-trial-at-once")
      say("answer told to iOS: \(newValue ? "at once" : "when connected")")
    }
  }

  func state() -> [String: Any] {
    ["log": lines.joined(separator: "\n"), "pushReady": pushAddress() != nil, "answerAtOnce": answerAtOnce]
  }

  /// Nothing of the trial stays: a keychain item outlives the app that wrote it.
  func clean() {
    SecItemDelete(Self.item as CFDictionary)
    registry?.desiredPushTypes = []
    lines = []
    try? FileManager.default.removeItem(at: Self.logFile)
  }

  // MARK: Log

  private static let logFile: URL = {
    let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent("ring-trial.log")
  }()

  func say(_ line: String) {
    let since = ring.map { String(format: " +%.1f", Date().timeIntervalSince($0.started)) } ?? ""
    lines.append("\(clock.string(from: Date()))\(since)  \(line)")
    lines = lines.suffix(1500)
    // Written with no protection, so it also holds what happens before the phone's first unlock.
    try? Data(lines.joined(separator: "\n").utf8).write(to: Self.logFile, options: [.atomic, .noFileProtection])
  }

  /// A line said once a second is said when it changes.
  private func sayOnce(_ line: String) {
    let key = line.replacingOccurrences(of: #" \([\d.]+ s\)"#, with: "", options: .regularExpression)
    guard key != lastAnswer else { return }
    lastAnswer = key
    say(line)
  }

  private func place() -> String {
    switch UIApplication.shared.applicationState {
    case .active: return "app in front"
    case .inactive: return "app covered"
    default: return "app behind"
    }
  }

  private func lock() -> String {
    UIApplication.shared.isProtectedDataAvailable ? "phone unlocked" : "phone locked"
  }

  private func route() -> String {
    let outs = AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType.rawValue).joined(separator: ", ")
    return "to \(outs.isEmpty ? "nothing" : outs)"
  }
}
