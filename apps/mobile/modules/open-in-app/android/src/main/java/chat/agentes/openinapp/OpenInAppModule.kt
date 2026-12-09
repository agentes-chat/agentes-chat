package chat.agentes.openinapp

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * A link opened in the app that claims it (an app link: github.com in GitHub), when one is installed. A Custom Tab,
 * where the app shows other sites' pages, never hands a link to an app, so the app asks Android first for an app that
 * is not a browser (Android 11 and later) and opens the page itself only when this answers false.
 */
class OpenInAppModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OpenInApp")

    AsyncFunction("open") { href: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return@AsyncFunction false
      val uri = Uri.parse(href)
      if (uri.scheme != "https" && uri.scheme != "http") return@AsyncFunction false
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      val intent = Intent(Intent.ACTION_VIEW, uri).apply {
        addCategory(Intent.CATEGORY_BROWSABLE)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REQUIRE_NON_BROWSER)
      }
      try {
        activity.startActivity(intent)
        true
      } catch (_: ActivityNotFoundException) {
        false
      }
    }
  }
}
