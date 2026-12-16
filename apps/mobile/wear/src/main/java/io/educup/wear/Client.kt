package io.educup.wear

import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.google.android.gms.wearable.*
import java.security.KeyStore
import javax.crypto.*
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

fun JSONObject.rows(key: String): List<JSONObject> {
    val a = optJSONArray(key) ?: return emptyList()
    return List(a.length()) { a.getJSONObject(it) }
}

private val http =
    OkHttpClient.Builder().followRedirects(false).retryOnConnectionFailure(false).build()

class Refused(val status: Int) : Exception()

class Client(private val context: Context) {
    val prefs = context.getSharedPreferences("wear", Context.MODE_PRIVATE)
    private val key: SecretKey
        get() {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            return store.getKey("wear", null) as? SecretKey
                ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
                    init(
                        KeyGenParameterSpec.Builder(
                                "wear",
                                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                            )
                            .setBlockModes("GCM")
                            .setEncryptionPaddings("NoPadding")
                            .setUnlockedDeviceRequired(true)
                            .build()
                    )
                    generateKey()
                }
        }

    fun save(data: JSONObject) {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key)
        prefs
            .edit()
            .putString(
                "grant",
                Base64.encodeToString(
                    c.iv + c.doFinal(data.toString().toByteArray()),
                    Base64.NO_WRAP,
                ),
            )
            .apply()
    }

    fun session(): JSONObject {
        val raw = Base64.decode(requireNotNull(prefs.getString("grant", null)), Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, raw, 0, 12))
        return JSONObject(String(c.doFinal(raw, 12, raw.size - 12)))
    }

    fun clear() {
        prefs.edit().clear().apply()
        context.getSystemService(NotificationManager::class.java).cancelAll()
        refreshSurfaces(context)
    }

    fun unlocked() =
        context.getSystemService(KeyguardManager::class.java).run {
            isDeviceSecure && !isDeviceLocked
        }

    suspend fun call(
        path: String,
        body: JSONObject? = null,
        audio: RequestBody? = null,
        link: JSONObject? = null,
    ): JSONObject =
        withContext(Dispatchers.IO) {
            val before = prefs.getString("grant", null)
            val s = link ?: session()
            val host = s.getString("server")
            require(host.startsWith("https://"))
            val builder =
                Request.Builder()
                    .url("$host/api/app/$path")
                    .header("X-Agentes-Client", "mobile")
                    .header("Accept-Language", s.getString("locale"))
            if (link == null) builder.header("X-Wear-Grant", s.getString("token"))
            (audio ?: body?.toString()?.toRequestBody("application/json".toMediaType()))?.let {
                builder.post(it)
            }
            http.newCall(builder.build()).execute().use {
                check(before == prefs.getString("grant", null))
                if (!it.isSuccessful) {
                    if (it.code == 401 && link == null) clear()
                    throw Refused(it.code)
                }
                JSONObject(it.body!!.string().ifBlank { "{}" })
            }
        }
}

class Phone : WearableListenerService() {
    override fun onMessageReceived(event: MessageEvent) {
        val client = Client(this)
        when (event.path) {
            "/wear/clear" -> client.clear()
            "/wear/wake" -> wake(this, String(event.data))
            "/wear/link" ->
                runCatching {
                    val data = JSONObject(String(event.data))
                    val response = runBlocking {
                        client.call(
                            "wear/exchange",
                            JSONObject().put("link", data.getString("link")),
                            link = data,
                        )
                    }
                    data.remove("link")
                    client.clear()
                    client.save(data.put("token", response.getString("token")))
                }
        }
    }
}
