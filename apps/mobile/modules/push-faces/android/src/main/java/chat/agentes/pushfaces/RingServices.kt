package chat.agentes.pushfaces

import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.content.ContextCompat
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/** Decline on the ring's notification (ADR 0298). */
class DeclineReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = CallRings.decline(context, CallRings.dataOf(intent.extras))
}

/**
 * Tells the server of a Decline with the app's own code and sign-in, no screen opened: `declineRing`
 * (src/features/calls/decline.ts), which tries until the ring's end. Android lets a pressed notification, and the
 * ring's own screen, start it.
 */
class DeclineService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val push = intent?.getStringExtra(PUSH) ?: return null
    val said = Arguments.createMap().apply { putString(PUSH, push) }
    return HeadlessJsTaskConfig(TASK, said, RingBook.RING_MS + STARTS_MS, true)
  }

  companion object {
    private const val TASK = "DeclineCall"
    private const val PUSH = "push"

    /** The app's code may take this long to start on a slow phone. */
    private const val STARTS_MS = 15_000L

    internal fun start(context: Context, push: String) {
      HeadlessJsTaskService.acquireWakeLockNow(context)
      try {
        context.startService(Intent(context, DeclineService::class.java).putExtra(PUSH, push))
      } catch (e: IllegalStateException) {
        // Android refuses it: the ring is gone here, and the caller hears no answer.
      }
    }
  }
}

/**
 * While the phone rings: keeps the app's process awake enough to hear a volume key, which silences a ring as it does a
 * phone call's (Android itself does so only for calls of its own phone system: elsewhere the key lowers the volume of
 * what sounds), and takes down on Android 7 what is past its time. Android lets the urgent push start it. Without it
 * the ring still sounds and stops.
 */
class RingService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private val volume = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.getIntExtra(STREAM, -1) in RINGERS) CallRings.silence(context)
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    ContextCompat.registerReceiver(this, volume, IntentFilter(VOLUME_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    handler.removeCallbacksAndMessages(null)
    CallRings.expire(this)
    val left = CallRings.left(this)
    if (left > 0) handler.postDelayed({ onStartCommand(null, 0, startId) }, left) else stopSelf()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    unregisterReceiver(volume)
    super.onDestroy()
  }

  companion object {
    /** `AudioManager.VOLUME_CHANGED_ACTION` and its extra: sent to every app, though not in the SDK. */
    private const val VOLUME_CHANGED = "android.media.VOLUME_CHANGED_ACTION"
    private const val STREAM = "android.media.EXTRA_VOLUME_STREAM_TYPE"
    private val RINGERS = setOf(AudioManager.STREAM_RING, AudioManager.STREAM_NOTIFICATION)

    internal fun start(context: Context) {
      try {
        context.startService(Intent(context, RingService::class.java))
      } catch (e: IllegalStateException) {
        // Started from the background with no leave to.
      }
    }

    /** A ring ended: with none left it goes too. */
    internal fun check(context: Context) {
      if (CallRings.left(context) <= 0) context.stopService(Intent(context, RingService::class.java))
    }
  }
}
