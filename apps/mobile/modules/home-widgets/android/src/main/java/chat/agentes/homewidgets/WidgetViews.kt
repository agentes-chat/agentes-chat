package chat.agentes.homewidgets

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.text.SpannableString
import android.text.Spanned
import android.text.style.TypefaceSpan
import android.util.Base64
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlin.math.max
import kotlin.math.roundToInt

/** Through 99:59:59 the system's elapsed-time clock fits in the same eight characters as the last day. */
internal const val CLOCK_WINDOW_MS = (100 * 3_600L - 1) * 1_000

/** A ground's colours in one theme (ADR 0323 §7), as the app wrote them for the card (features/home-widgets/card.ts). */
internal class Tones(
  val ground: Int,
  val ink: Int,
  val muted: Int,
  val accent: Int,
  val go: Int,
  val goInk: Int,
  val line: Int,
  val good: Int,
  val bad: Int,
) {
  companion object {
    fun of(json: JSONObject?): Tones? = json?.let { t ->
      runCatching {
        fun c(name: String) = Color.parseColor(t.getString(name))
        Tones(c("ground"), c("ink"), c("muted"), c("accent"), c("go"), c("goInk"), c("line"), c("good"), c("bad"))
      }.getOrNull()
    }
  }
}

/** A widget's look (ADR 0323 §7): its ground's colours in each theme, the voice of its reading and its texture. */
internal class Look(val voice: String, val dots: Boolean, val light: Tones, val dark: Tones) {
  fun tones(night: Boolean) = if (night) dark else light

  companion object {
    fun of(card: JSONObject?): Look? {
      val look = card?.optJSONObject("look") ?: return null
      val light = Tones.of(look.optJSONObject("light")) ?: return null
      val dark = Tones.of(look.optJSONObject("dark")) ?: return null
      return Look(look.optString("voice"), look.optString("texture") == "dots", light, dark)
    }
  }
}

/** When a custom widget's countdown comes (ADR 0323 §7), as the app writes it: `toISOString()`. */
internal fun countdownAt(card: JSONObject?): Long? {
  val to = card?.optJSONObject("countdown")?.optString("to").orEmpty()
  if (to.isEmpty()) return null
  val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
  return runCatching { format.parse(to)?.time }.getOrNull()
}

/** Match fitEnd in the launcher's available dp. Some hosts ignore RemoteViews' outline when drawing a bitmap. */
private fun sceneBitmap(context: Context, source: Bitmap, width: Int, height: Int): Bitmap {
  // Enlarge the original cells by whole pixels before the launcher scales the scene to the tile.
  val bitmap = Bitmap.createBitmap(360, 300, Bitmap.Config.ARGB_8888)
  val fit = minOf(width.toFloat() / bitmap.width, height.toFloat() / bitmap.height)
  val radius = context.resources.getDimension(R.dimen.home_widget_radius) /
    (context.resources.displayMetrics.density * fit)
  val canvas = Canvas(bitmap)
  canvas.clipPath(Path().apply {
    // Only the bottom right touches a corner. The other edges fade into the ground.
    addRoundRect(-radius, -radius, bitmap.width.toFloat(), bitmap.height.toFloat(), radius, radius, Path.Direction.CW)
  })
  canvas.drawBitmap(source, null, Rect(0, 0, bitmap.width, bitmap.height), Paint().apply { isFilterBitmap = false })
  return bitmap
}

/** One full RemoteViews update, including the empty state after sign-out or removal (ADR 0307). */
internal fun widgetViews(context: Context, card: JSONObject?, options: Bundle): RemoteViews {
  val views = RemoteViews(context.packageName, R.layout.home_widget)
  val config = context.resources.configuration
  val landscape = config.orientation == Configuration.ORIENTATION_LANDSCAPE
  val width = options.getInt(if (landscape) AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH
    else AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 330).coerceAtLeast(96)
  val height = options.getInt(if (landscape) AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT
    else AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 190).coerceAtLeast(80)
  val scale = config.fontScale
  val compact = width < 264 * scale
  val stamp = card?.optString("stamp").orEmpty()
  val status = card?.optString("status").orEmpty()
  val delta = card?.optJSONObject("delta")
  val chart = card?.optJSONObject("chart")
  val agent = card?.optString("agent").orEmpty()
  fun px(dp: Int) = (dp * context.resources.displayMetrics.density).roundToInt()
  fun image(png: String?): Bitmap? {
    if (png.isNullOrEmpty()) return null
    return runCatching {
      val bytes = Base64.decode(png, Base64.DEFAULT)
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    }.getOrNull()
  }
  val face = image(card?.optString("face"))

  fun visible(id: Int, show: Boolean) = views.setViewVisibility(id, if (show) View.VISIBLE else View.GONE)
  fun text(id: Int, label: CharSequence) {
    views.setTextViewText(id, label)
    visible(id, label.isNotEmpty())
  }

  // A look (ADR 0323 §7) paints each theme's colour where the launcher picks it as it draws (Android 12 and later).
  // Before, one theme: the one now, on its ground and in its charts alike, until the next update.
  val look = Look.of(card)
  val nightNow = config.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
  val perTheme = Build.VERSION.SDK_INT >= 31
  fun paint(id: Int, method: String, pick: (Tones) -> Int) {
    val shown = look ?: return
    if (perTheme) views.setColorInt(id, method, pick(shown.light), pick(shown.dark))
    else views.setInt(id, method, pick(shown.tones(nightNow)))
  }
  if (look != null) {
    if (perTheme) {
      // Its ground in place of the surface, the system's corners kept for the clip.
      views.setColorInt(android.R.id.background, "setBackgroundColor", look.light.ground, look.dark.ground)
      views.setViewOutlinePreferredRadiusDimen(android.R.id.background, R.dimen.home_widget_radius)
    } else {
      // Older hosts draw the rounded shape under the artwork.
      visible(R.id.home_widget_ground, true)
      paint(R.id.home_widget_ground, "setColorFilter") { it.ground }
    }
    // The launcher resolves the texture's two palettes on Android 12 and later.
    val dots = look.dots && perTheme
    visible(R.id.home_widget_dots, dots)
    visible(R.id.home_widget_fade, dots)
    if (dots) {
      paint(R.id.home_widget_dots, "setColorFilter") { it.line }
      paint(R.id.home_widget_fade, "setColorFilter") { it.ground }
    }
    for (id in intArrayOf(R.id.home_widget_title, R.id.home_widget_stamp, R.id.home_widget_small_stamp, R.id.home_widget_lines)) {
      paint(id, "setTextColor") { it.muted }
    }
    for (id in intArrayOf(R.id.home_widget_value, R.id.home_widget_clock, R.id.home_widget_mono_clock)) {
      paint(id, "setTextColor") { it.accent }
    }
    paint(R.id.home_widget_status, "setTextColor") { it.ink }
    paint(R.id.home_widget_agent, "setTextColor") { it.ink }
    paint(R.id.home_widget_increase, "setTextColor") { it.good }
    paint(R.id.home_widget_decrease, "setTextColor") { it.bad }
  }
  // Keep the stamp above the sky and the reading to its left. A narrow tile has room below the reading instead.
  val art = card?.optJSONObject("art")?.takeIf {
    look != null && status.isEmpty() && chart == null && height >= (if (compact) 168 else 112) * scale
  }
  val reserve = if (art != null && !compact) (width * 0.31f).roundToInt() else 0
  val leftInset = (width * 0.43f).roundToInt()
  val topInset = ((if (compact) 100 else 36) * scale).roundToInt()
  fun scene(key: String) = image(art?.optString(key))?.let {
    sceneBitmap(context, it, width - leftInset, height - topInset)
  }
  val current = if (perTheme) null else scene(if (nightNow) "dark" else "light")
  for ((id, key) in listOf(R.id.home_widget_day_scene to "light", R.id.home_widget_night_scene to "dark")) {
    views.setImageViewBitmap(id, if (perTheme) scene(key) else current)
    views.setViewPadding(id, px(leftInset), px(topInset), 0, 0)
  }
  for (id in intArrayOf(R.id.home_widget_value, R.id.home_widget_clock, R.id.home_widget_mono_clock,
      R.id.home_widget_increase, R.id.home_widget_decrease, R.id.home_widget_detail)) {
    views.setViewPadding(id, 0, 0, px(reserve), 0)
  }

  // Its voice in the system's nearest family: Android has no rounded one, so a display voice is the heaviest sans.
  val family = when (look?.voice) {
    "display" -> "sans-serif-black"
    "mono", "dots" -> "monospace"
    else -> null
  }
  fun voiced(words: String): CharSequence = if (family == null || words.isEmpty()) words else
    SpannableString(words).apply { setSpan(TypefaceSpan(family), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }

  text(R.id.home_widget_title, card?.optString("title") ?: context.getString(R.string.home_widget_brand))
  text(R.id.home_widget_stamp, if (compact) "" else stamp)
  text(R.id.home_widget_small_stamp, if (compact) stamp else "")
  text(R.id.home_widget_status, status)

  // Budget in dp, leaving the date and any failure visible even at large system text sizes.
  var room = height - 16 - 17 * scale
  if (compact && stamp.isNotEmpty()) room -= 4 + 14 * scale
  if (status.isNotEmpty()) room -= 4 + 15 * scale
  val labeled = chart != null && room >= 64 * scale + 24 && canLabelBars(chart, width - 32, scale)
  // The system keeps time with the app asleep. At the target replace the clock with the completion message.
  val left = countdownAt(card)?.let { it - System.currentTimeMillis() }
  val clock = !labeled && left != null && left in 1..CLOCK_WINDOW_MS && Build.VERSION.SDK_INT >= 24
  val value = when {
    labeled || clock -> ""
    left != null && left <= 0 -> card?.optJSONObject("countdown")?.optString("done").orEmpty()
    else -> card?.optString("value").orEmpty()
  }
  text(R.id.home_widget_value, voiced(value))
  // A launcher can reapply this update to the same views, including when changing voice or withdrawing the card.
  visible(R.id.home_widget_clock, clock && family != "monospace")
  visible(R.id.home_widget_mono_clock, clock && family == "monospace")
  if (clock) {
    val id = if (family == "monospace") R.id.home_widget_mono_clock else R.id.home_widget_clock
    // Reserve space for the widest time so the digits never move as a second ticks.
    val size = minOf(30f, (width - 32 - reserve) / (5f * scale))
    views.setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_SP, max(12f, size))
    views.setChronometer(id, SystemClock.elapsedRealtime() + left, null, true)
    views.setChronometerCountDown(id, true)
  }
  val reading = value.isNotEmpty() || clock
  if (reading) room -= 8 + 36 * scale
  // A custom widget's main button, at its foot, when a line of its words still fits above it.
  val label = card?.optJSONObject("button")?.optString("label").orEmpty()
  val press = max(36f, 14 * scale + 16)
  val withButton = label.isNotEmpty() && chart == null && room >= 24 + press + 17 * scale
  visible(R.id.home_widget_push, withButton)
  visible(R.id.home_widget_button, withButton)
  if (withButton) {
    views.setTextViewText(R.id.home_widget_button_label, label)
    paint(R.id.home_widget_button_plate, "setColorFilter") { it.go }
    paint(R.id.home_widget_button_label, "setTextColor") { it.goInk }
    room -= 24 + press
  }
  val change = if (room >= 4 + 17 * scale) delta?.optString("text").orEmpty() else ""
  // Resolve both text colors in the launcher's theme, including after a switch with the app closed.
  val up = delta?.optBoolean("up") == true
  text(R.id.home_widget_increase, if (up) change else "")
  text(R.id.home_widget_decrease, if (up) "" else change)
  if (change.isNotEmpty()) room -= 4 + 17 * scale

  val said = card?.optString("note").orEmpty()
  val speechHeight = 8 + 12 + 17 * scale
  val showSpeech = look != null && !compact && !labeled && said.isNotEmpty() && status.isEmpty() &&
    room >= speechHeight + (if (chart != null) 48 else 8)
  visible(R.id.home_widget_speech, showSpeech)
  visible(R.id.home_widget_speaker, showSpeech && face != null)
  views.setImageViewBitmap(R.id.home_widget_speaker, if (showSpeech) face else null)
  text(R.id.home_widget_note, if (showSpeech) said else "")
  if (showSpeech) {
    paint(R.id.home_widget_bubble, "setColorFilter") { it.line }
    paint(R.id.home_widget_note, "setTextColor") { it.ink }
    views.setViewPadding(R.id.home_widget_speech, 0, 0, px(reserve / 2), 0)
    room -= speechHeight
  }

  val lines = card?.optJSONArray("lines")
  val detail = when {
    labeled || (showSpeech && lines?.optString(0) == said) -> ""
    lines == null -> context.getString(R.string.home_widget_empty)
    else -> (0 until lines.length()).joinToString("\n") { lines.optString(it) }
  }
  val count = ((room - 12) / (17 * scale)).toInt().coerceIn(0, 4)
  val showDetail = detail.isNotEmpty() && count > 0
  // In a two-column tile the avatar and the comparison compete for the same line. Keep the note readable.
  val note = showDetail && reading
  val size = if (note && width < 160 * scale) 12f else 13f
  val textWidth = if (note) Paint().apply { textSize = size * scale }.measureText(detail) else 0f
  val available = width - reserve
  val withFace = !showSpeech && note && face != null && (textWidth <= available - 56 || textWidth > available - 32)
  val noteLines = if (textWidth > available - 32) 2 else 1
  val maxLines = if (note) minOf(noteLines, count) else max(1, count)
  visible(R.id.home_widget_detail, showDetail)
  views.setTextViewTextSize(R.id.home_widget_lines, TypedValue.COMPLEX_UNIT_SP, size)
  views.setInt(R.id.home_widget_lines, "setMaxLines", maxLines)
  text(R.id.home_widget_lines, if (showDetail) detail else "")
  views.setImageViewBitmap(R.id.home_widget_face, if (withFace) face else null)
  visible(R.id.home_widget_face, withFace)
  if (showDetail) room -= 8 + 17 * scale * (if (note) maxLines else minOf(count, lines?.length() ?: count))

  val byline = when {
    labeled -> listOf(chart?.optString("unit").orEmpty(), chart?.optString("note").orEmpty().ifEmpty { agent })
      .filter { it.isNotEmpty() }.joinToString(" · ")
    chart == null && room > 24 + 17 * scale && !withFace && !showSpeech && !withButton -> agent
    else -> ""
  }
  val footer = byline.isNotEmpty() && room >= 40 + 76 * scale
  visible(R.id.home_widget_byline, footer)
  text(R.id.home_widget_agent, if (footer) byline else "")
  views.setImageViewBitmap(R.id.home_widget_agent_face, if (footer) face else null)
  visible(R.id.home_widget_agent_face, footer && face != null)
  if (footer) room -= 24 + 17 * scale

  // The trend runs to the edges of the surface. Other charts follow the text insets.
  val inset = if (chart?.optString("style") == "line") 0 else 16
  val bottom = if (footer) 0 else inset
  views.setViewPadding(R.id.home_widget_chart, px(inset), 0, px(inset), px(bottom))
  val plotHeight = (room - 8 - bottom).roundToInt()
  // A cached RemoteViews can be inflated under either theme. A single bitmap would leave the day ink on a
  // night surface until the next data refresh. Supply both variants in the same update.
  fun plot(night: Boolean): android.graphics.Bitmap? {
    if (chart == null || plotHeight < 8) return null
    val mode = if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
    val themed = if (config.uiMode and Configuration.UI_MODE_NIGHT_MASK == mode) context else
      context.createConfigurationContext(Configuration(config).apply {
        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or mode
      })
    // A look's chart is its accent on its ground, both shades of it alike, as the app draws a lit card's.
    val tones = look?.tones(if (perTheme) night else nightNow)
    val accent = card.optString(if (night) "dark" else "light")
    val color = tones?.accent ?: runCatching { Color.parseColor(accent) }.getOrDefault(themed.getColor(R.color.home_widget_ink))
    val shade = tones?.accent
      ?: runCatching { Color.parseColor(card.optString(if (night) "light" else "dark")) }.getOrDefault(color)
    return drawChart(themed, chart, color, shade, width - 2 * inset, plotHeight, labeled, tones)
  }
  val light = plot(false)
  views.setImageViewBitmap(R.id.home_widget_light_chart, light)
  views.setImageViewBitmap(R.id.home_widget_dark_chart, plot(true))
  views.setContentDescription(R.id.home_widget_chart, chart?.let { barDescription(it) })
  visible(R.id.home_widget_chart, light != null)
  return views
}
