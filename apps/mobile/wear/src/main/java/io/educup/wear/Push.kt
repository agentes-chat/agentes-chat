package io.educup.wear

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.*
import java.util.UUID
import kotlinx.coroutines.*
import org.json.JSONObject

fun register(context: Context, scope: CoroutineScope) {
    if (FirebaseApp.getApps(context).isEmpty()) return
    FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
        scope.launch {
            runCatching { Client(context).call("wear/push", JSONObject().put("token", token)) }
        }
    }
}

class Push : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        message.data["body"]?.let { wake(this, it) }
    }

    override fun onNewToken(token: String) {
        runCatching {
            runBlocking { Client(this@Push).call("wear/push", JSONObject().put("token", token)) }
        }
    }
}

fun eventKey(org: String, id: String) = UUID.fromString(org).toString() + "/" + UUID.fromString(id)

// Both transports carry only a hint. Re-read the inbox, never trust a pushed target or text.
@Synchronized
fun wake(context: Context, raw: String) {
    runCatching {
        val data = JSONObject(raw)
        val org = data.getString("orgId")
        val id = data.getString("notificationId")
        val key = eventKey(org, id)
        val client = Client(context)
        val manager = context.getSystemService(NotificationManager::class.java)
        val inbox = runBlocking { client.call("organizations/$org/notifications") }
        val n = inbox.rows("items").find { it.getString("id") == id && it.isNull("readAt") }
        if (n == null) {
            manager.cancel(key, 1)
            return
        }
        if (
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
                PackageManager.PERMISSION_GRANTED
        )
            return
        val revision = n.optString("updatedAt") + ":" + n.optInt("count")
        if (client.prefs.getString(key, null) == revision) return
        updateCounts(context, runBlocking { client.call("watch") })
        val label = context.getString(R.string.pending)
        manager.createNotificationChannel(
            NotificationChannel("events", label, NotificationManager.IMPORTANCE_DEFAULT)
        )
        val intent = Intent(context, Main::class.java).putExtra("pending", true)
        val open = PendingIntent.getActivity(context, 1, intent, PendingIntent.FLAG_IMMUTABLE)
        val notification =
            Notification.Builder(context, "events")
                .setContentTitle(label)
                .setSmallIcon(R.drawable.notice)
                .setVisibility(Notification.VISIBILITY_SECRET)
                .setContentIntent(open)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
        if (n.getJSONObject("source").has("channelId") && !n.optBoolean("waiting")) {
            val action = Intent(context, Main::class.java).setIdentifier(key).putExtra("event", key)
            val reply =
                PendingIntent.getActivity(
                    context,
                    2,
                    action,
                    PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                )
            val title = context.getString(R.string.reply)
            notification.addAction(
                Notification.Action.Builder(null, title, reply)
                    .addRemoteInput(RemoteInput.Builder("reply").setLabel(title).build())
                    .setAuthenticationRequired(true)
                    .build()
            )
        }
        manager.notify(key, 1, notification.build())
        client.prefs.edit().putString(key, revision).apply()
    }
}
