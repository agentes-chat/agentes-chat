import ExpoModulesCore
import UIKit

/// A link opened in the app that claims it (a universal link: github.com in GitHub, a Figma file in Figma), when one is
/// installed. Safari's view, where the app shows other sites' pages, never hands a link to an app, so the app asks iOS
/// first and opens the page itself only when this answers false.
public class OpenInAppModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OpenInApp")

    AsyncFunction("open") { (href: String, promise: Promise) in
      guard let url = URL(string: href), url.scheme == "https" || url.scheme == "http" else {
        promise.resolve(false)
        return
      }
      UIApplication.shared.open(url, options: [.universalLinksOnly: true]) { opened in
        promise.resolve(opened)
      }
    }.runOnQueue(.main)
  }
}
