package chat.agentes.pushfaces

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.OnBackPressedCallback
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import java.lang.ref.WeakReference

/**
 * A call answered on a locked phone (ADR 0298, "An Android phone rings by itself"): the call alone, over the lock
 * screen, drawn by the app's code as a root of its own (`LockedCall`, src/features/calls/LockedCall.tsx). Only this
 * activity and the ring's go over the lock screen: the app's own, with every other screen, never does, so Android
 * itself keeps it behind the lock. Left by Back or Home, the call goes on in its ongoing notification.
 */
class LockedCallActivity : ReactActivity() {
  /** Android brought it back after closing the app: the call was left with it. */
  private var restored = false

  override fun getMainComponentName(): String = ROOT

  override fun createReactActivityDelegate(): ReactActivityDelegate = object : ReactActivityDelegate(this, ROOT) {
    override fun getLaunchOptions(): Bundle {
      if (restored) return Bundle()
      val data = CallRings.dataOf(this@LockedCallActivity.intent.extras)
      val from = CallRings.callerOf(data)
      return Bundle().apply {
        putString("push", data["body"])
        putString("name", from.name)
        putString("face", from.id)
        putString("photo", from.photo)
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    restored = savedInstanceState != null
    super.onCreate(null)
    if (restored) return finishAndRemoveTask()
    @Suppress("DEPRECATION")
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
    current = WeakReference(this)
    // Never the app's own Back, which would move screens nobody sees.
    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          moveTaskToBack(true)
        }
      },
    )
  }

  override fun onResume() {
    super.onResume()
    CallRings.cover(this, true)
  }

  override fun onPause() {
    CallRings.cover(this, false)
    super.onPause()
  }

  companion object {
    private const val ROOT = "LockedCall"
    private var current = WeakReference<LockedCallActivity>(null)

    internal fun open(from: Activity, data: Map<String, String>) {
      from.startActivity(
        Intent(from, LockedCallActivity::class.java)
          .putExtras(CallRings.bundleOf(data))
          // One call at a time: another one answered takes this one's place, on a root of its own.
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
      )
    }

    /** The call is over: the lock screen comes back. */
    internal fun leave() = on { finishAndRemoveTask() }

    /** The app, on this call, once the person unlocks the phone. */
    internal fun unlock() = on { CallRings.openUnlocked(this, CallRings.dataOf(intent.extras)) }

    private fun on(act: LockedCallActivity.() -> Unit) {
      val activity = current.get() ?: return
      activity.runOnUiThread { activity.act() }
    }
  }
}
