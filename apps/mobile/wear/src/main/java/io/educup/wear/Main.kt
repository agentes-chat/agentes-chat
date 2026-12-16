package io.educup.wear

import android.Manifest
import android.app.RemoteInput
import android.content.*
import android.media.MediaRecorder
import android.os.Bundle
import android.speech.RecognizerIntent
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.*
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.focus.*
import androidx.compose.ui.input.rotary.onRotaryScrollEvent
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.wear.compose.material3.*
import androidx.wear.input.RemoteInputIntentHelper
import com.google.android.gms.wearable.Wearable
import java.io.File
import java.text.DateFormat
import java.util.Date
import java.util.UUID
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.asRequestBody
import org.json.JSONObject

@Composable
private fun CenteredText(value: String) {
    Text(value, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
}

class Main : ComponentActivity() {
    private val client by lazy { Client(this) }
    private var player: android.media.MediaPlayer? = null
    private var recorder: MediaRecorder? = null
    private val take by lazy { File(cacheDir, "take.m4a") }
    private var recording by mutableStateOf(false)
    private var duration by mutableLongStateOf(0)
    private var started = 0L
    private var resumed by mutableIntStateOf(0)
    private var generation by mutableIntStateOf(0)
    private val listener =
        SharedPreferences.OnSharedPreferenceChangeListener { _, k ->
            if (k == null || k == "grant") {
                discard()
                generation++
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        client.prefs.registerOnSharedPreferenceChangeListener(listener)
        take.delete()
        setContent { MaterialTheme { key(generation) { App() } } }
    }

    private fun discard() {
        player?.release()
        player = null
        recorder?.release()
        recorder = null
        recording = false
        duration = 0
        take.delete()
    }

    override fun onStart() {
        super.onStart()
        resumed++
    }

    override fun onStop() {
        player?.pause()
        if (recording) discard()
        super.onStop()
    }

    override fun onDestroy() {
        discard()
        client.prefs.unregisterOnSharedPreferenceChangeListener(listener)
        super.onDestroy()
    }

    @Composable
    private fun App() {
        val scope = rememberCoroutineScope()
        val es = remember {
            runCatching { client.session().getString("locale") }.getOrNull()?.startsWith("es")
                ?: (resources.configuration.locales[0].language == "es")
        }
        fun t(en: String, spanish: String) = if (es) spanish else en
        val home = t("Home", "Inicio")
        val chats = t("Chats", "Chats")
        val agents = t("Agents", "Agentes")
        val inbox = t("Inbox", "Bandeja")
        val paired = client.prefs.contains("grant")
        var page by remember {
            mutableStateOf(if (intent.getBooleanExtra("pending", false)) inbox else home)
        }
        var snapshot by remember { mutableStateOf(JSONObject()) }
        var external by remember { mutableStateOf(listOf<JSONObject>()) }
        var notices by remember { mutableStateOf(listOf<JSONObject>()) }
        var detail by remember { mutableStateOf(JSONObject()) }
        var status by remember { mutableStateOf("") }
        var busy by remember { mutableStateOf(false) }
        var draft by remember { mutableStateOf("") }
        var operation by remember { mutableStateOf("") }
        var clientId by remember { mutableStateOf("") }
        var voice by remember { mutableStateOf(false) }
        val orgs = snapshot.rows("orgs")
        fun workspace(id: String) =
            orgs.find { it.getString("id") == id }?.getString("name").orEmpty()
        fun reset() {
            discard()
            operation = ""
            draft = ""
            detail = JSONObject()
            voice = false
            page = home
        }
        suspend fun refresh() {
            val data = client.call("watch")
            val manager = getSystemService(android.app.NotificationManager::class.java)
            snapshot = data
            external = emptyList()
            notices = emptyList()
            updateCounts(this@Main, data)
            external =
                data.rows("orgs").flatMap {
                    client.call("wear/external/" + it.getString("id")).rows("items")
                }
            notices =
                data.rows("orgs").flatMap {
                    val org = it.getString("id")
                    client
                        .call("organizations/$org/notifications")
                        .rows("items")
                        .filter { n ->
                            val unread = n.isNull("readAt")
                            if (!unread) manager.cancel(eventKey(org, n.getString("id")), 1)
                            unread || n.optBoolean("waiting")
                        }
                        .map { n -> n.put("orgId", org) }
                }
        }
        fun runTask(block: suspend () -> Unit) {
            if (busy) return
            busy = true
            status = ""
            scope.launch {
                try {
                    block()
                } catch (e: Exception) {
                    status =
                        when (e) {
                            is java.io.IOException -> t("Offline. Retry", "Sin conexión. Reintenta")
                            is Refused -> {
                                reset()
                                snapshot = JSONObject()
                                external = emptyList()
                                notices = emptyList()
                                if (e.status == 409) {
                                    if (runCatching { refresh() }.isSuccess)
                                        t("Request changed", "Solicitud modificada")
                                    else
                                        t(
                                            "Request changed. Refresh",
                                            "Solicitud modificada. Actualiza",
                                        )
                                } else t("Continue on phone", "Continúa en el teléfono")
                            }
                            else -> t("Could not finish. Retry", "No se pudo completar. Reintenta")
                        }
                } finally {
                    busy = false
                }
            }
        }
        suspend fun openChat(org: String, id: String) {
            detail = client.call("watch/chats/$org/$id")
            page = "chat"
            client.call("organizations/$org/channels/$id/read", JSONObject())
            voice = client.call("organizations/$org/voice/allowed").optBoolean("allowed")
        }
        suspend fun review(org: String, id: String, agent: String, channel: String) {
            val data = client.call("wear/review/$org/$id")
            check(data.getString("agentId") == agent && data.getString("channelId") == channel)
            detail = data.put("orgId", org).put("id", id)
            page = "approval"
        }
        val mic =
            rememberLauncherForActivityResult(RequestPermission()) { ok ->
                if (!ok) status = t("Microphone denied", "Micrófono denegado")
                else
                    runCatching {
                            discard()
                            recorder =
                                MediaRecorder(this@Main).also {
                                    it.setAudioSource(MediaRecorder.AudioSource.MIC)
                                    it.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                                    it.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                                    it.setOutputFile(take)
                                    it.prepare()
                                    it.start()
                                }
                            started = android.os.SystemClock.elapsedRealtime()
                            recording = true
                        }
                        .onFailure {
                            discard()
                            status = t("Recording failed", "Error al grabar")
                        }
            }
        var notifications by remember(resumed) {
            mutableStateOf(getSystemService(android.app.NotificationManager::class.java).areNotificationsEnabled())
        }
        val notify = rememberLauncherForActivityResult(RequestPermission()) { notifications = it }
        val input =
            rememberLauncherForActivityResult(StartActivityForResult()) { result ->
                val data = result.data ?: return@rememberLauncherForActivityResult
                draft =
                    data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
                        ?: RemoteInput.getResultsFromIntent(data)
                            ?.getCharSequence("reply")
                            ?.toString()
                            .orEmpty()
                clientId = UUID.randomUUID().toString()
            }
        // A return from the background rechecks access. Never replay a write on reconnect.
        LaunchedEffect(resumed) {
            if (resumed > 1 && paired && !busy) {
                runTask {
                    refresh()
                    if (page == "chat") openChat(detail.getString("orgId"), detail.getString("id"))
                    if (page == "approval") reset()
                }
            }
        }
        LaunchedEffect(paired) {
            if (paired) {
                register(applicationContext, scope)
                runTask {
                    refresh()
                    val reply =
                        RemoteInput.getResultsFromIntent(intent)
                            ?.getCharSequence("reply")
                            ?.toString()
                    val key = intent.getStringExtra("event")
                    if (!reply.isNullOrBlank() && key != null) {
                        val n =
                            notices.firstOrNull {
                                eventKey(it.getString("orgId"), it.getString("id")) == key
                            }
                        val channel = n?.getJSONObject("source")?.optString("channelId")
                        if (n != null && !channel.isNullOrEmpty()) {
                            openChat(n.getString("orgId"), channel)
                            draft = reply
                            clientId = UUID.randomUUID().toString()
                            intent = Intent()
                        }
                    }
                }
            }
        }
        BackHandler(page != home || operation.isNotEmpty()) { if (!busy) reset() }
        val scroll = key(page, operation, recording, duration, draft) { rememberScrollState() }
        val focus = remember { FocusRequester() }
        LaunchedEffect(page) { focus.requestFocus() }
        @Composable
        fun row(label: String, action: () -> Unit) {
            Button(
                onClick = action,
                enabled = !busy,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            ) {
                CenteredText(label)
            }
        }
        val org = detail.optString("orgId")
        val id = detail.optString("id")
        val base = "organizations/$org"
        Column(
            Modifier.fillMaxSize()
                .onRotaryScrollEvent {
                    scope.launch { scroll.scrollBy(it.verticalScrollPixels) }
                    true
                }
                .focusRequester(focus)
                .focusable()
                .verticalScroll(scroll)
                .padding(horizontal = 22.dp, vertical = 38.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            CenteredText(if (page in listOf(home, chats, agents, inbox)) page else workspace(org))
            if (busy) CenteredText(t("Loading…", "Cargando…"))
            if (status.isNotBlank()) CenteredText(status)
            if (!paired) {
                CenteredText(t("Open EducUp OS on your phone", "Abre EducUp OS en el teléfono"))
                row(t("Link", "Vincular")) {
                    val retry = t("Check phone connection", "Revisa la conexión")
                    status = t("Connecting…", "Conectando…")
                    Wearable.getNodeClient(this@Main)
                        .connectedNodes
                        .addOnFailureListener { status = retry }
                        .addOnSuccessListener { nodes ->
                            val phone = nodes.singleOrNull()
                            if (phone == null) status = retry
                            else
                                Wearable.getMessageClient(this@Main)
                                    .sendMessage(phone.id, "/wear/pair", byteArrayOf())
                                    .addOnFailureListener { status = retry }
                                    .addOnSuccessListener {
                                        status = t("Confirm on phone", "Confirma en el teléfono")
                                    }
                        }
                }
                return@Column
            }
            if (page != home) row(home) { reset() }
            if (page == "chat") row(t("Refresh", "Actualizar")) { runTask { openChat(org, id) } }
            when (page) {
                home -> {
                    val at = client.prefs.getLong("at", 0)
                    if (at != 0L && snapshot.length() == 0)
                        CenteredText(
                            t("Saved counts", "Conteos guardados") +
                                " · " +
                                count(this@Main, true) +
                                " / " +
                                count(this@Main, false)
                        )
                    if (at != 0L)
                        CenteredText(
                            t("Last sync ", "Última sincronización ") +
                                DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(at))
                        )
                    row(t("Refresh", "Actualizar")) { runTask { refresh() } }
                    if (!notifications) {
                        CenteredText(t("Notifications off", "Notificaciones desactivadas"))
                        row(t("Enable alerts", "Activar alertas")) {
                            if (client.prefs.getBoolean("asked", false)) {
                                startActivity(
                                    Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                        .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName)
                                )
                            } else {
                                client.prefs.edit().putBoolean("asked", true).apply()
                                notify.launch(Manifest.permission.POST_NOTIFICATIONS)
                            }
                        }
                    }
                    for (tab in listOf(inbox, chats, agents)) row(tab) { page = tab }
                    if (notices.isNotEmpty() || external.isNotEmpty())
                        row(t("Alerts", "Alertas") + " · " + (notices.size + external.size)) {
                            page = inbox
                        }
                    if (snapshot.rows("now").isEmpty() && !busy)
                        CenteredText(t("No activity", "Sin actividad"))
                    for (item in snapshot.rows("now")) {
                        val o = item.getString("orgId")
                        row(
                            workspace(o) +
                                " · " +
                                item.getString("agentName") +
                                "\n" +
                                item.getString("line")
                        ) {
                            runTask {
                                val approval = item.optJSONObject("approval")
                                if (approval != null)
                                    review(
                                        o,
                                        approval.getString("id"),
                                        item.getString("agentId"),
                                        item.optString("channelId"),
                                    )
                                else if (item.optString("kind") in listOf("question", "secret"))
                                    page = inbox
                                else if (!item.isNull("channelId"))
                                    openChat(o, item.getString("channelId"))
                                else page = agents
                            }
                        }
                    }
                    row(t("Unlink", "Desvincular")) {
                        runTask {
                            client.call("wear/unlink", JSONObject())
                            client.clear()
                        }
                    }
                }
                chats,
                agents -> {
                    val list = snapshot.rows(if (page == chats) "chats" else "team")
                    if (list.isEmpty()) CenteredText(t("Nothing here", "Sin resultados"))
                    for (item in list) {
                        val o = item.getString("orgId")
                        row(
                            workspace(o) +
                                " · " +
                                item.getString("name") +
                                " " +
                                if (page == agents)
                                    when (item.optString("presence")) {
                                        "online" -> t("Online", "En línea")
                                        "busy" -> t("Busy", "Ocupado")
                                        "away",
                                        "out" -> t("Away", "Ausente")
                                        else -> t("Offline", "Sin conexión")
                                    }
                                else item.optInt("unread").toString()
                        ) {
                            runTask {
                                val channel =
                                    if (page == chats) item.getString("id")
                                    else
                                        client
                                            .call(
                                                "organizations/$o/dms",
                                                JSONObject().put("agentId", item.getString("id")),
                                            )
                                            .getString("channelId")
                                openChat(o, channel)
                            }
                        }
                    }
                }
                inbox -> {
                    for (request in external) {
                        row(
                            workspace(request.getString("orgId")) +
                                " · " +
                                request.getString("title")
                        ) {
                            detail = request
                            page = "approval"
                        }
                    }
                    if (notices.isEmpty() && external.isEmpty())
                        CenteredText(t("All caught up", "Todo al día"))
                    for (n in notices) {
                        val o = n.getString("orgId")
                        val source = n.getJSONObject("source")
                        row(
                            workspace(o) +
                                " · " +
                                n.getJSONObject("latest").optString("title", t("Alert", "Alerta"))
                        ) {
                            runTask {
                                client.call(
                                    "organizations/$o/notifications/" + n.getString("id") + "/read",
                                    JSONObject().put("read", true),
                                )
                                getSystemService(android.app.NotificationManager::class.java)
                                    .cancel(eventKey(o, n.getString("id")), 1)
                                when {
                                    source.has("questionId") -> {
                                        detail =
                                            client
                                                .call(
                                                    "organizations/$o/questions/" +
                                                        source.getString("questionId")
                                                )
                                                .put("orgId", o)
                                        page = "question"
                                    }
                                    source.has("approvalId") -> {
                                        val a =
                                            snapshot.rows("now").first {
                                                it.optJSONObject("approval")?.optString("id") ==
                                                    source.getString("approvalId") &&
                                                    it.getString("orgId") == o
                                            }
                                        review(
                                            o,
                                            source.getString("approvalId"),
                                            a.getString("agentId"),
                                            a.optString("channelId"),
                                        )
                                    }
                                    source.has("channelId") ->
                                        openChat(o, source.getString("channelId"))
                                    else ->
                                        status = t("Continue on phone", "Continúa en el teléfono")
                                }
                            }
                        }
                    }
                }
                "approval" -> {
                    CenteredText(
                        snapshot
                            .rows("team")
                            .find {
                                it.getString("id") == detail.getString("agentId") &&
                                    it.getString("orgId") == org
                            }
                            ?.getString("name") ?: detail.getString("agentId")
                    )
                    for (field in
                        listOf("title", "tool", "channelId", "content", "expiresAt")) CenteredText(
                        detail.getString(field)
                    )
                    if (operation.isEmpty()) {
                        row(t("Approve", "Aprobar")) { operation = "approve" }
                        row(t("Reject", "Rechazar")) { operation = "refuse" }
                    } else {
                        row(
                            if (operation == "approve")
                                t("Confirm approval", "Confirmar aprobación")
                            else t("Confirm rejection", "Confirmar rechazo")
                        ) {
                            if (!client.unlocked())
                                status = t("Unlock watch first", "Desbloquea el reloj")
                            else
                                runTask {
                                    val decision = operation
                                    operation = ""
                                    val body =
                                        JSONObject()
                                            .put("decision", decision)
                                            .put("revision", detail.getString("revision"))
                                    if (detail.has("operation"))
                                        client.call(
                                            "wear/external/$org",
                                            body
                                                .put("id", id)
                                                .put("channelId", detail.getString("channelId"))
                                                .put("operation", detail.getString("operation")),
                                        )
                                    else client.call("wear/review/$org/$id", body)
                                    reset()
                                    refresh()
                                }
                        }
                        row(t("Cancel", "Cancelar")) { operation = "" }
                    }
                }
                "chat",
                "question" -> {
                    val chat = page == "chat"
                    CenteredText(detail.getString(if (chat) "name" else "text"))
                    for (m in detail.rows("messages")) CenteredText(
                        m.getJSONObject("author").getString("name") + " · " + m.getString("text")
                    )
                    if (recording) {
                        row(t("Stop", "Detener")) {
                            runCatching {
                                    recorder?.stop()
                                    recorder?.release()
                                    recorder = null
                                    recording = false
                                    duration = android.os.SystemClock.elapsedRealtime() - started
                                    clientId = UUID.randomUUID().toString()
                                }
                                .onFailure { discard() }
                        }
                    } else if (draft.isBlank() && duration == 0L) {
                        row(t("Write", "Escribir")) {
                            val ri =
                                RemoteInput.Builder("reply")
                                    .setLabel(t("Reply", "Responder"))
                                    .build()
                            input.launch(
                                RemoteInputIntentHelper.putRemoteInputsExtra(
                                    RemoteInputIntentHelper.createActionRemoteInputIntent(),
                                    listOf(ri),
                                )
                            )
                        }
                        row(t("Dictate", "Dictar")) {
                            input.launch(
                                Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                                    .putExtra(
                                        RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                                        RecognizerIntent.LANGUAGE_MODEL_FREE_FORM,
                                    )
                            )
                        }
                        if (chat && voice)
                            row(t("Record", "Grabar")) {
                                mic.launch(Manifest.permission.RECORD_AUDIO)
                            }
                    } else {
                        CenteredText(if (duration > 0) "${duration/1000} s" else draft)
                        if (duration > 0)
                            row(t("Listen", "Escuchar")) {
                                player?.release()
                                player =
                                    android.media.MediaPlayer().apply {
                                        setDataSource(take.absolutePath)
                                        prepare()
                                        start()
                                    }
                            }
                        row(t("Send", "Enviar")) {
                            runTask {
                                when {
                                    !chat ->
                                        client.call(
                                            "$base/questions/$id/answer",
                                            JSONObject().put("text", draft),
                                        )
                                    duration > 0 ->
                                        client.call(
                                            "$base/channels/$id/voice",
                                            audio =
                                                MultipartBody.Builder()
                                                    .setType(MultipartBody.FORM)
                                                    .addFormDataPart(
                                                        "file",
                                                        "voice.m4a",
                                                        take.asRequestBody(
                                                            "audio/mp4".toMediaType()
                                                        ),
                                                    )
                                                    .addFormDataPart("clientId", clientId)
                                                    .addFormDataPart("peaks", "[]")
                                                    .addFormDataPart(
                                                        "durationMs",
                                                        duration.toString(),
                                                    )
                                                    .build(),
                                        )
                                    else ->
                                        client.call(
                                            "$base/channels/$id/messages",
                                            JSONObject()
                                                .put("body", draft)
                                                .put("clientId", clientId),
                                        )
                                }
                                discard()
                                draft = ""
                                status = t("Sent", "Enviado")
                                if (chat) openChat(org, id)
                                else {
                                    reset()
                                    refresh()
                                }
                            }
                        }
                    }
                    if (recording || draft.isNotEmpty() || duration > 0)
                        row(t("Cancel", "Cancelar")) {
                            discard()
                            draft = ""
                        }
                }
            }
        }
    }
}
