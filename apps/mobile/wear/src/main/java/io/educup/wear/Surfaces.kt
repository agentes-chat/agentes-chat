package io.educup.wear

import android.app.PendingIntent
import android.content.*
import androidx.wear.protolayout.*
import androidx.wear.tiles.RequestBuilders
import androidx.wear.tiles.TileBuilders
import androidx.wear.tiles.TileService
import androidx.wear.watchface.complications.data.*
import androidx.wear.watchface.complications.datasource.*
import com.google.common.util.concurrent.Futures

fun updateCounts(context: Context, data: org.json.JSONObject) {
    val now = data.rows("now")
    Client(context)
        .prefs
        .edit()
        .putLong("at", data.getLong("at"))
        .putInt("working", now.count { it.optString("kind") == "working" })
        .putInt(
            "pending",
            now.count { it.optString("kind") in listOf("question", "secret", "approval") },
        )
        .apply()
    refreshSurfaces(context)
}

fun refreshSurfaces(context: Context) {
    for (tile in listOf(ActivityTile::class.java, PendingTile::class.java)) TileService.getUpdater(
            context
        )
        .requestUpdate(tile)
    for (source in
        listOf(
            WorkingCount::class.java,
            PendingCount::class.java,
        )) ComplicationDataSourceUpdateRequester.create(context, ComponentName(context, source))
        .requestUpdateAll()
}

fun freshCounts(paired: Boolean, at: Long, now: Long) = paired && at > 0 && now - at in 0..900000L

fun count(context: Context, pending: Boolean): String {
    val p = Client(context).prefs
    if (!freshCounts(p.contains("grant"), p.getLong("at", 0), System.currentTimeMillis()))
        return "?"
    return p.getInt(if (pending) "pending" else "working", 0).toString()
}

abstract class Counts(private val pending: Boolean) : SuspendingComplicationDataSourceService() {
    private fun data(value: String) =
        ShortTextComplicationData.Builder(
                PlainComplicationText.Builder(value).build(),
                PlainComplicationText.Builder(
                        getString(if (pending) R.string.pending else R.string.working)
                    )
                    .build(),
            )
            .setTapAction(
                PendingIntent.getActivity(
                    this,
                    if (pending) 1 else 0,
                    Intent(this, Main::class.java).putExtra("pending", pending),
                    PendingIntent.FLAG_IMMUTABLE,
                )
            )
            .build()

    override fun getPreviewData(type: ComplicationType) = data("2")

    override suspend fun onComplicationRequest(request: ComplicationRequest) =
        data(count(this, pending))
}

class WorkingCount : Counts(false)

class PendingCount : Counts(true)

abstract class Summary(private val pending: Boolean) : TileService() {
    override fun onTileRequest(
        requestParams: RequestBuilders.TileRequest
    ): com.google.common.util.concurrent.ListenableFuture<TileBuilders.Tile> {
        val activity =
            ActionBuilders.AndroidActivity.Builder()
                .setPackageName(packageName)
                .setClassName(Main::class.java.name)
                .addKeyToExtraMapping(
                    "pending",
                    ActionBuilders.AndroidBooleanExtra.Builder().setValue(pending).build(),
                )
                .build()
        val click =
            ModifiersBuilders.Clickable.Builder()
                .setOnClick(
                    ActionBuilders.LaunchAction.Builder().setAndroidActivity(activity).build()
                )
                .build()
        val label = getString(if (pending) R.string.pending else R.string.working)
        val text =
            LayoutElementBuilders.Text.Builder()
                .setText("$label · " + count(this, pending))
                .setFontStyle(LayoutElementBuilders.FontStyle.Builder().setSize(DimensionBuilders.sp(18f)).build())
                .setMultilineAlignment(LayoutElementBuilders.TEXT_ALIGN_CENTER)
                .setMaxLines(2)
                .build()
        val surface =
            LayoutElementBuilders.Box.Builder()
                .setWidth(DimensionBuilders.expand())
                .setHeight(DimensionBuilders.expand())
                .setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
                .setVerticalAlignment(LayoutElementBuilders.VERTICAL_ALIGN_CENTER)
                .setModifiers(ModifiersBuilders.Modifiers.Builder().setClickable(click).build())
                .addContent(text)
                .build()
        val layout = LayoutElementBuilders.Layout.Builder().setRoot(surface).build()
        val entry = TimelineBuilders.TimelineEntry.Builder().setLayout(layout).build()
        return Futures.immediateFuture(
            TileBuilders.Tile.Builder()
                .setResourcesVersion("1")
                .setFreshnessIntervalMillis(900000)
                .setTileTimeline(
                    TimelineBuilders.Timeline.Builder().addTimelineEntry(entry).build()
                )
                .build()
        )
    }

    override fun onTileResourcesRequest(requestParams: RequestBuilders.ResourcesRequest) =
        Futures.immediateFuture(ResourceBuilders.Resources.Builder().setVersion("1").build())
}

class ActivityTile : Summary(false)

class PendingTile : Summary(true)
