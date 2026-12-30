package chat.agentes.homewidgets

import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.util.Size
import android.util.TypedValue
import android.widget.RemoteViews
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.TimeZone
import kotlin.concurrent.thread
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * What the widget shows with no dashboard widget on it: the person's agents, worded and drawn by their server for the
 * day ahead (ADR 0307, addendum of 2026-12-30). The app is closed most of that day, so the widget reads by itself, with
 * a key that opens this one answer and ends with the app's sign-in. The iPhone's is widgets/HomeTeam.swift.
 */
internal object HomeTeam {
  /** The person's agents as a placement's choice, over a widget they allowed. */
  const val KEY = "team"
  private const val WAY = "HomeTeam.json"
  private const val TIMEOUT_MS = 10_000
  private const val EVERY_MS = 30 * 60_000L

  /** An answer newer than this is good for whatever happens to the widgets meanwhile. */
  const val FRESH_MS = 5 * 60_000L

  /** Far from the numbers WorkManager counts up from zero: one scheduled under another's takes its place. */
  internal const val NOW = 0x41474E01
  private const val LATER = 0x41474E02

  /** Where the agents are read and with what, as the app left it (features/home-widgets/logic.ts). */
  private fun way(context: Context) = parse(WidgetFiles.read(context, WAY))

  private fun parse(json: String?) = json?.let { runCatching { JSONObject(it) }.getOrNull() }

  /** Each size has an answer of its own. */
  private fun name(size: Size) = "HomeTeam-${size.width}x${size.height}.json"

  private fun kept(context: Context, size: Size): JSONObject? {
    val key = way(context)?.optString("key") ?: return null
    return parse(WidgetFiles.read(context, name(size)))?.takeIf { it.optString("key") == key }
  }

  /** From the app: null takes the agents away, with all that was kept of them. */
  fun tell(context: Context, json: String?): Boolean {
    if (json == WidgetFiles.read(context, WAY)) return true
    if (!WidgetFiles.write(context, WAY, json)) return false
    if (json == null) WidgetFiles.clear(context, "HomeTeam-")
    HomeCards.updateAll(context)
    look(context)
    return true
  }

  /**
   * Reads them again as soon as there is network, and each half hour from then on while they are on the Home Screen.
   * `olderThanMs`: not when the last answer is newer than that. Never for a moment from now: the system does what waits
   * when it suits it, long after, and not before the phone's next use when its screen is off.
   */
  fun look(context: Context, olderThanMs: Long = 0) {
    val jobs = context.getSystemService(JobScheduler::class.java) ?: return
    val sizes = HomeCards.teamSizes(context)
    if (sizes.isEmpty() || way(context) == null) {
      jobs.cancel(NOW)
      jobs.cancel(LATER)
      return
    }
    fun job(id: Int) = JobInfo.Builder(id, ComponentName(context, HomeTeamJob::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
    // The system refuses an app with too many of them: the next look asks again.
    runCatching {
      if (jobs.getPendingJob(LATER) == null) jobs.schedule(job(LATER).setPeriodic(EVERY_MS).build())
      val read = sizes.minOf { WidgetFiles.savedAt(context, name(it)) }
      if (System.currentTimeMillis() - read >= olderThanMs) {
        // A phone long asleep holds a plain job until someone picks it up, and a push came now. The system says no to an
        // expedited one past its share of the day.
        val soon = Build.VERSION.SDK_INT >= 31 &&
          jobs.schedule(job(NOW).setExpedited(true).build()) == JobScheduler.RESULT_SUCCESS
        if (!soon) jobs.schedule(job(NOW).build())
      }
    }
  }

  /**
   * Asks the server for every size they are shown at. False when one had no answer. One at a time: of two that start
   * together, the second asks only for what the first didn't bring.
   */
  @Synchronized
  fun read(context: Context): Boolean {
    val answered = HomeCards.teamSizes(context).map { size -> runCatching { ask(context, size) }.getOrDefault(false) }
    HomeCards.updateAll(context)
    return answered.all { it }
  }

  private fun ask(context: Context, size: Size): Boolean {
    val way = way(context) ?: return true
    val key = way.getString("key")
    val last = kept(context, size)
    // What the phone has already, which the answer leaves out.
    val have = listOf("scenes", "faces").flatMap { last?.optJSONObject(it)?.keys()?.asSequence()?.toList().orEmpty() }
    val address = Uri.parse(way.getString("url")).buildUpon().appendEncodedPath("api/app/home-widget/team")
      .appendQueryParameter("w", "${size.width}")
      .appendQueryParameter("h", "${size.height}")
      .appendQueryParameter("tz", TimeZone.getDefault().id)
      .appendQueryParameter("have", have.take(90).joinToString(","))
      .build()
    val call = URL(address.toString()).openConnection() as HttpURLConnection
    try {
      call.connectTimeout = TIMEOUT_MS
      call.readTimeout = TIMEOUT_MS
      call.setRequestProperty("Authorization", "Bearer $key")
      call.setRequestProperty("Accept-Language", way.getString("language"))
      // The sign-in ended somewhere else: the app finds out as it opens.
      if (call.responseCode == 401) return WidgetFiles.write(context, name(size), null)
      if (call.responseCode != 200) return false
      val team = JSONObject(call.inputStream.bufferedReader().use { it.readText() })
      val moments = team.getJSONArray("moments")
      val scenes = team.getJSONObject("scenes")
      val faces = team.getJSONObject("faces")
      fun fill(into: JSONObject, what: String, name: String) {
        if (!into.has(name)) last?.optJSONObject(what)?.opt(name)?.let { into.put(name, it) }
      }
      for (i in 0 until moments.length()) {
        val scene = moments.getJSONObject(i).getString("scene")
        fill(scenes, "scenes", scene)
        val standing = scenes.getJSONObject(scene).getJSONArray("faces")
        for (j in 0 until standing.length()) fill(faces, "faces", standing.getJSONObject(j).getString("face"))
      }
      // Signed out, or someone else signed in, while it was on its way.
      if (way(context)?.optString("key") != key) return true
      return WidgetFiles.write(context, name(size), team.put("key", key).toString())
    } finally {
      call.disconnect()
    }
  }

  private fun momentsOf(team: JSONObject): List<JSONObject> {
    val moments = team.optJSONArray("moments") ?: return emptyList()
    return List(moments.length()) { moments.getJSONObject(it) }
  }

  /** When what is on the Home Screen changes with nothing read: each moment to come. */
  fun turns(context: Context): List<Long> =
    HomeCards.teamSizes(context).mapNotNull { kept(context, it) }.flatMap(::momentsOf).map { it.optLong("from") }

  /** The moment that is on: its picture and its words, in the picture's sky. */
  fun views(context: Context, id: Int, options: Bundle): RemoteViews {
    val size = widgetSize(context, options)
    val sheet = sheet(context, options, size)
    val shown = runCatching { shown(context, size, sheet) }.getOrNull() ?: still(context, size, sheet)
    val views = RemoteViews(context.packageName, R.layout.home_team)
    fun px(dp: Float) = (dp * context.resources.displayMetrics.density).roundToInt()
    // The picture leaves this much room, whatever the size the person reads at: words the server measured at `dp` go
    // back to it before they are cut, or to `least` of it.
    val scale = context.resources.configuration.fontScale.coerceIn(1f, 1.15f)
    fun write(view: Int, words: String, dp: Float, family: String, alpha: Int, lines: Int = 1, least: Float = 1f) {
      val whole = Paint().apply {
        typeface = Typeface.create(family, Typeface.NORMAL)
        textSize = dp * scale
      }.measureText(words)
      // Two lines hold less than twice one: a word that doesn't fit goes whole to the next.
      val room = if (lines > 1) shown.room * 1.7f else shown.room
      views.setTextViewText(view, words)
      views.setTextViewTextSize(
        view, TypedValue.COMPLEX_UNIT_DIP, dp * scale * (room / max(1f, whole)).coerceIn(least / scale, 1f),
      )
      views.setInt(view, "setMaxLines", lines)
      views.setInt(view, "setMaxWidth", px(shown.room))
      views.setTextColor(view, Color.argb(alpha, Color.red(shown.ink), Color.green(shown.ink), Color.blue(shown.ink)))
    }
    write(R.id.home_team_title, shown.title, 17f, "sans-serif-medium", 255, least = 0.8f)
    write(R.id.home_team_line, shown.line, 13f, "sans-serif", 209, shown.lines)
    views.setImageViewBitmap(R.id.home_team_scene, shown.picture)
    // Its links are the app's own.
    val url = Uri.parse(shown.url).takeIf { it.scheme == "agenteschat" } ?: Uri.parse(HOME)
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val open = PendingIntent.getActivity(context, id, HomeCards.open(context, url), flags)
    views.setOnClickPendingIntent(android.R.id.background, open)
    return views
  }

  private const val HOME = "agenteschat://agents"

  private class Shown(
    val title: String,
    val line: String,
    val lines: Int,
    val url: String,
    val ink: Int,
    val room: Float,
    val picture: Bitmap,
  )

  /**
   * How large a picture to hand the launcher, which makes a widget some dp shorter or longer than it says, and another
   * shape once the phone is turned. From Android 12 the layout holds it by the corner the words start from
   * (HomeTeamScene), so it goes past all of that and nobody's head moves under the words. Before, its corners are cut
   * here, which takes the size as it was said.
   */
  private fun sheet(context: Context, options: Bundle, size: Size): Size {
    if (Build.VERSION.SDK_INT < 31) return size
    fun most(now: Int, side: String) = max(now, options.getInt(side)) + 48
    val height = most(size.height, AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
    // The system refuses a widget with a screen and a half of pixels.
    val screen = context.resources.configuration.let { it.screenWidthDp * it.screenHeightDp }
    val width = min(most(size.width, AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH), screen / height)
    return Size(max(size.width, width), height)
  }

  private fun shown(context: Context, size: Size, sheet: Size): Shown? {
    val team = kept(context, size) ?: return null
    val now = System.currentTimeMillis()
    val moments = momentsOf(team)
    val moment = moments.lastOrNull { it.getLong("from") <= now } ?: moments.firstOrNull() ?: return null
    val scene = team.getJSONObject("scenes").getJSONObject(moment.getString("scene"))
    val faces = scene.getJSONArray("faces")
    val cells = image(scene.getString("cells")) ?: return null
    val picture = draw(context, sheet, cells, box(0.0, 0.0, scene)) { canvas, sharp ->
      for (i in 0 until faces.length()) {
        val face = faces.getJSONObject(i)
        // One the server couldn't draw isn't there.
        val png = image(team.getJSONObject("faces").optString(face.getString("face"))) ?: continue
        canvas.drawBitmap(png, null, box(face.getDouble("x"), face.getDouble("y"), face), sharp)
      }
    }
    return Shown(
      moment.getString("title"), moment.getString("line"), moment.getInt("lines"), moment.getString("url"),
      Color.parseColor(scene.getString("ink")), scene.getDouble("room").toFloat(), picture,
    )
  }

  /**
   * Until there is an answer: before the app was first opened, signed out, or on a server from before this one. One of
   * three pictures fills any size (packages/engine/scripts/home-team-still.ts): the agents under the words, in the
   * middle, or beside them, at the right of a wide one.
   */
  private fun still(context: Context, size: Size, sheet: Size): Shown {
    // As the server does: a larger placement has larger pixels, never a small city lost in its sky.
    val zoom = max(2f, min(size.height / 85f, size.width / 78f).roundToInt().toFloat()) / 2
    val width = size.width / zoom
    val wide = width >= 320
    val id = when {
      wide -> R.drawable.home_team_medium
      width >= 160 -> R.drawable.home_team_small
      else -> R.drawable.home_team_narrow
    }
    val whole = BitmapFactory.decodeResource(context.resources, id)
    val (w, h) = whole.width * zoom / STILL_DENSITY to whole.height * zoom / STILL_DENSITY
    val left = (size.width - w) * if (wide) 1f else 0.5f
    val top = max(0f, size.height - h)
    val picture = draw(context, sheet, whole, RectF(left, top, left + w, top + h))
    // Beside the words, who stands there and the moon take the last 186 of it.
    val words = if (wide) (width - 186) * zoom else size.width - 30f
    return Shown(
      context.getString(R.string.home_team_name), context.getString(R.string.home_team_line), 2, HOME, Color.WHITE,
      words, picture,
    )
  }

  /** Pixels to the dp, in the still pictures. */
  private const val STILL_DENSITY = 3f

  private fun image(png: String): Bitmap? {
    val bytes = Base64.decode(png, Base64.DEFAULT)
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
  }

  private fun box(x: Double, y: Double, of: JSONObject) =
    RectF(x.toFloat(), y.toFloat(), (x + of.getDouble("width")).toFloat(), (y + of.getDouble("height")).toFloat())

  /**
   * `ground` at its place in a picture of this size, in dp: its pixels stay whole and its edges go on mirrored. Then
   * whoever stands in it.
   */
  private fun draw(
    context: Context, sheet: Size, ground: Bitmap, at: RectF, stand: (Canvas, Paint) -> Unit = { _, _ -> },
  ): Bitmap {
    val screen = context.resources.displayMetrics
    val (width, height) = (sheet.width * screen.density).roundToInt() to (sheet.height * screen.density).roundToInt()
    val out = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { density = screen.densityDpi }
    val canvas = Canvas(out).apply { scale(screen.density, screen.density) }
    val whole = RectF(0f, 0f, ground.width.toFloat(), ground.height.toFloat())
    val city = Paint().apply {
      isFilterBitmap = false
      shader = BitmapShader(ground, Shader.TileMode.MIRROR, Shader.TileMode.MIRROR).apply {
        setLocalMatrix(Matrix().apply { setRectToRect(whole, at, Matrix.ScaleToFit.FILL) })
      }
    }
    // Over a lower picture its sky goes on.
    canvas.drawColor(ground.getPixel(0, 0))
    canvas.drawRect(0f, max(0f, at.top), sheet.width.toFloat(), sheet.height.toFloat(), city)
    stand(canvas, Paint().apply { isFilterBitmap = false })
    if (Build.VERSION.SDK_INT >= 31) return out
    // Before Android 12 the launcher leaves a widget's corners as they come.
    val round = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val radius = context.resources.getDimension(R.dimen.home_widget_radius)
    val cut = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      shader = BitmapShader(out, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
    }
    Canvas(round).drawRoundRect(RectF(0f, 0f, width.toFloat(), height.toFloat()), radius, radius, cut)
    return round
  }
}

/** The system's turn to read them again, the app open or not. */
class HomeTeamJob : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    thread(name = "home-team") {
      val answered = runCatching { HomeTeam.read(applicationContext) }.getOrDefault(false)
      // The one of each half hour comes back by itself.
      jobFinished(params, !answered && params.jobId == HomeTeam.NOW)
    }
    return true
  }

  override fun onStopJob(params: JobParameters) = true
}
