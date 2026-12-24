import ExpoModulesCore
import UIKit

struct MenuEntry: Record {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var subtitle: String?
  @Field var symbol: String?
  /// A face in the symbol's place: a picture's address, a file's or its bytes (`data:`).
  @Field var image: String?
  /// The choice in use: the system's check.
  @Field var on: Bool = false
  @Field var destructive: Bool = false
  @Field var disabled: Bool = false
  /// Consecutive entries of one section stand together, with the system's line between sections.
  @Field var section: String?
  /// The section's own words, said by its first entry.
  @Field var heading: String?
}

struct MenuAsk: Record {
  @Field var title: String = ""
  @Field var entries: [MenuEntry] = []
  /// Where it grows from, in the window's points.
  @Field var x: Double = 0
  @Field var y: Double = 0
  @Field var width: Double = 1
  @Field var height: Double = 1
  /// The point of that place the menu hangs from; the system's own choice without it.
  @Field var attachX: Double?
  @Field var attachY: Double?
  /// A pick answers as it is made; anything else waits for the menu to be gone, since it may present something.
  @Field var choice: Bool = false
}

/// The button UIKit opens the menu from: nothing to see or to press, there while its menu is.
private final class MenuAnchor: UIButton {
  var onEnd: (() -> Void)?
  var attach: CGPoint?

  override func menuAttachmentPoint(for configuration: UIContextMenuConfiguration) -> CGPoint {
    attach ?? super.menuAttachmentPoint(for: configuration)
  }

  override func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    willEndFor configuration: UIContextMenuConfiguration,
    animator: UIContextMenuInteractionAnimating?
  ) {
    super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
    if let animator {
      animator.addCompletion { [weak self] in self?.onEnd?() }
    } else {
      onEnd?()
    }
  }
}

/// The system's menu, opened by the app at the place a finger touched: a row, the value at its end, a button. SwiftUI's
/// and UIKit's own menus only open from the control they belong to, and the app's rows are React Native's.
public final class FingerMenuModule: Module {
  private static let faceSide: CGFloat = 28
  private var anchor: UIView?

  public func definition() -> ModuleDefinition {
    Name("FingerMenu")

    Constant("available") {
      if #available(iOS 17.4, *) { return true }
      return false
    }

    AsyncFunction("show") { (ask: MenuAsk, promise: Promise) in
      guard #available(iOS 17.4, *), let host = Self.front()?.view else {
        promise.resolve(nil)
        return
      }
      self.anchor?.removeFromSuperview()
      var picked: String?
      var answered = false
      let answer = { (id: String?) in
        if answered { return }
        answered = true
        promise.resolve(id)
      }
      let button = MenuAnchor(type: .custom)
      button.frame = host.convert(CGRect(x: ask.x, y: ask.y, width: ask.width, height: ask.height), from: nil)
      button.isAccessibilityElement = false
      if let x = ask.attachX, let y = ask.attachY { button.attach = CGPoint(x: x, y: y) }
      button.preferredMenuElementOrder = .fixed
      button.menu = Self.menu(of: ask) { id in
        picked = id
        if ask.choice { answer(id) }
      }
      button.showsMenuAsPrimaryAction = true
      host.addSubview(button)
      self.anchor = button
      button.onEnd = { [weak self, weak button] in
        button?.removeFromSuperview()
        if self?.anchor === button { self?.anchor = nil }
        // The pick's own handler can come a turn later than the menu's end.
        DispatchQueue.main.async { answer(picked) }
      }
      button.performPrimaryAction()
    }
    .runOnQueue(.main)
  }

  private static func menu(of ask: MenuAsk, pick: @escaping (String) -> Void) -> UIMenu {
    var groups: [(section: String?, entries: [MenuEntry])] = []
    for entry in ask.entries {
      if let last = groups.last, last.section == entry.section {
        groups[groups.count - 1].entries.append(entry)
      } else {
        groups.append((entry.section, [entry]))
      }
    }
    let menus = groups.map { group -> UIMenu in
      let actions = group.entries.map { entry -> UIAction in
        var attributes: UIMenuElement.Attributes = []
        if entry.destructive { attributes.insert(.destructive) }
        if entry.disabled { attributes.insert(.disabled) }
        return UIAction(
          title: entry.title,
          subtitle: entry.subtitle,
          image: face(entry.image) ?? entry.symbol.flatMap { UIImage(systemName: $0) },
          attributes: attributes,
          state: entry.on ? .on : .off
        ) { _ in pick(entry.id) }
      }
      return UIMenu(title: group.entries.first?.heading ?? "", options: .displayInline, children: actions)
    }
    // One group with no words of its own is the menu itself.
    if menus.count == 1, menus[0].title.isEmpty { return UIMenu(title: ask.title, children: menus[0].children) }
    return UIMenu(title: ask.title, children: menus as [UIMenuElement])
  }

  /// A face as the app draws it in a list: square, its corners at 30%, in its own colours.
  private static func face(_ address: String?) -> UIImage? {
    guard let address, let url = URL(string: address), let data = try? Data(contentsOf: url),
      let picture = UIImage(data: data)
    else { return nil }
    let box = CGRect(x: 0, y: 0, width: faceSide, height: faceSide)
    return UIGraphicsImageRenderer(size: box.size).image { _ in
      UIBezierPath(roundedRect: box, cornerRadius: faceSide * 0.3).addClip()
      picture.draw(in: box)
    }.withRenderingMode(.alwaysOriginal)
  }

  /// The screen in front: the last one presented that isn't on its way out.
  private static func front() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    var at = (scene?.windows.first { $0.isKeyWindow } ?? scene?.windows.first)?.rootViewController
    while let next = at?.presentedViewController, !next.isBeingDismissed { at = next }
    return at
  }
}
