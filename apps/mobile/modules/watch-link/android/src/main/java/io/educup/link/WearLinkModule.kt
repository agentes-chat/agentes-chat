package io.educup.link

import android.app.AlertDialog
import com.google.android.gms.wearable.MessageClient
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

class WearLinkModule : Module(), MessageClient.OnMessageReceivedListener {
    @Volatile private var session: Map<String, String>? = null
    private val worker = Executors.newSingleThreadExecutor()
    private val http = OkHttpClient.Builder().followRedirects(false).build()

    override fun definition() = ModuleDefinition {
        Name("WearLink")
        OnCreate {
            appContext.reactContext?.let {
                Wearable.getMessageClient(it).addListener(this@WearLinkModule)
            }
        }
        OnDestroy {
            appContext.reactContext?.let {
                Wearable.getMessageClient(it).removeListener(this@WearLinkModule)
            }
            worker.shutdown()
        }
        Function("share") { next: Map<String, String> ->
            val old = session
            if (old != null && (old["server"] != next["server"] || old["cookie"] != next["cookie"]))
                revoke(old)
            session = next
        }
        Function("wake") { org: String, id: String ->
            val ctx = appContext.reactContext ?: return@Function
            val data =
                JSONObject().put("orgId", org).put("notificationId", id).toString().toByteArray()
            Wearable.getNodeClient(ctx).connectedNodes.addOnSuccessListener { nodes ->
                nodes.forEach {
                    Wearable.getMessageClient(ctx).sendMessage(it.id, "/wear/wake", data)
                }
            }
        }
        Function("clear") {
            session?.let { revoke(it) }
            session = null
        }
    }

    private fun request(s: Map<String, String>, action: String): JSONObject {
        val server = s.getValue("server")
        require(server.startsWith("https://"))
        val req =
            Request.Builder()
                .url("$server/api/app/wear/$action")
                .header("Cookie", s.getValue("cookie"))
                .header("X-Agentes-Client", "mobile")
                .post("{}".toRequestBody("application/json".toMediaType()))
                .build()
        return http.newCall(req).execute().use {
            check(it.isSuccessful)
            JSONObject(it.body!!.string())
        }
    }

    private fun revoke(old: Map<String, String>) {
        worker.execute { runCatching { request(old, "revoke") } }
        val ctx = appContext.reactContext ?: return
        Wearable.getNodeClient(ctx).connectedNodes.addOnSuccessListener { nodes ->
            nodes.forEach {
                Wearable.getMessageClient(ctx).sendMessage(it.id, "/wear/clear", byteArrayOf())
            }
        }
    }

    override fun onMessageReceived(event: MessageEvent) {
        val s = session ?: return
        val activity = appContext.currentActivity ?: return
        if (event.path != "/wear/pair" || !activity.hasWindowFocus()) return
        val spanish = s["locale"]?.startsWith("es") == true
        activity.runOnUiThread {
            if (activity.isFinishing || session != s) return@runOnUiThread
            AlertDialog.Builder(activity)
                .setTitle(
                    if (spanish) "¿Vincular este reloj con EducUp OS?"
                    else "Link this watch to EducUp OS?"
                )
                .setMessage(s["server"])
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(android.R.string.ok) { _, _ ->
                    worker.execute {
                        runCatching {
                            if (session != s) return@runCatching
                            val payload =
                                request(s, "link")
                                    .put("server", s["server"])
                                    .put("locale", s["locale"])
                            if (session == s)
                                Wearable.getMessageClient(activity)
                                    .sendMessage(
                                        event.sourceNodeId,
                                        "/wear/link",
                                        payload.toString().toByteArray(),
                                    )
                        }
                    }
                }
                .show()
        }
    }
}
