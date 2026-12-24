package com.heykeo.call

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * A call's sound. Everything about the call is touched on the main thread; the microphone and the
 * speaker each have a thread of their own.
 */
class KeoCallModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val main = Handler(Looper.getMainLooper())

  private class Call(val audio: AudioManager, val modeBefore: Int, val mic: Microphone, val speaker: Speaker) {
    var focus: AudioFocusRequest? = null
    var devices: AudioDeviceCallback? = null
  }

  @Volatile private var call: Call? = null

  override fun definition() = ModuleDefinition {
    Name("KeoCall")
    Events("audio", "hold")

    AsyncFunction("start") {
      end()
      mapOf("echoCanceller" to begin())
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("play") { wav: ByteArray, promise: Promise ->
      val c = call
      if (c == null) promise.resolve(false)
      else c.speaker.play(wav, { promise.resolve(it) }, { promise.reject(CodedException("PLAY", it.message ?: "Keo's voice could not be played.", it)) })
    }.runOnQueue(Queues.MAIN)

    Function("hush") { call?.speaker?.hush() }

    Function("setMuted") { muted: Boolean -> call?.mic?.muted = muted }

    AsyncFunction("stop") { end() }.runOnQueue(Queues.MAIN)

    OnDestroy { main.post { end() } }

    View(WaveView::class) {
      Prop("mood") { view: WaveView, mood: String -> view.mood = mood }
      Prop("level") { view: WaveView, level: Float -> view.level = level }
      Prop("colors") { view: WaveView, colors: IntArray -> view.setColors(colors) }
    }
  }

  private fun begin(): Boolean {
    val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val before = audio.mode
    // The phone's call mode comes first: the echo canceller works on this path.
    audio.mode = AudioManager.MODE_IN_COMMUNICATION
    val mic = Microphone(
      { frame -> sendEvent("audio", mapOf("pcm" to Base64.encodeToString(frame, Base64.NO_WRAP))) },
      { main.post { if (call != null) sendEvent("hold", mapOf("on" to true, "lost" to true)) } }
    )
    try {
      route(audio)
      mic.start()
    } catch (e: Exception) {
      mic.stop()
      unroute(audio)
      audio.mode = before
      throw CodedException("MIC", e.message ?: "The microphone could not be opened.", e)
    }
    val c = Call(audio, before, mic, Speaker())
    call = c
    // Other apps' music stops during the call; a real phone call puts Keo on hold.
    if (Build.VERSION.SDK_INT >= 26) {
      val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
          AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
        )
        .setOnAudioFocusChangeListener({ change ->
          if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            call?.speaker?.hush()
            sendEvent("hold", mapOf("on" to true))
          } else if (change == AudioManager.AUDIOFOCUS_GAIN) sendEvent("hold", mapOf("on" to false))
        }, main)
        .build()
      audio.requestAudioFocus(request)
      c.focus = request
    }
    // Headphones plugged in or taken out during the call.
    val devices = object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) { if (call != null) route(audio) }
      override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) { if (call != null) route(audio) }
    }
    audio.registerAudioDeviceCallback(devices, main)
    c.devices = devices
    // The volume keys change the call's volume.
    appContext.currentActivity?.volumeControlStream = AudioManager.STREAM_VOICE_CALL
    return mic.echoCanceller
  }

  private fun end() {
    val c = call ?: return
    call = null
    c.devices?.let { c.audio.unregisterAudioDeviceCallback(it) }
    c.speaker.release()
    c.mic.stop()
    if (Build.VERSION.SDK_INT >= 26) c.focus?.let { c.audio.abandonAudioFocusRequest(it) }
    unroute(c.audio)
    c.audio.mode = c.modeBefore
    appContext.currentActivity?.volumeControlStream = AudioManager.USE_DEFAULT_STREAM_TYPE
  }

  /** A headset when there is one, otherwise the loudspeaker (never the earpiece). */
  @Suppress("DEPRECATION")
  private fun route(audio: AudioManager) {
    if (Build.VERSION.SDK_INT >= 31) {
      val all = audio.availableCommunicationDevices
      val device = HEADSETS.firstNotNullOfOrNull { type -> all.firstOrNull { it.type == type } }
        ?: all.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
      if (device != null) audio.setCommunicationDevice(device)
      return
    }
    val wired = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in HEADSETS && it.type != AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
    audio.isSpeakerphoneOn = !wired
  }

  @Suppress("DEPRECATION")
  private fun unroute(audio: AudioManager) {
    if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice()
    else audio.isSpeakerphoneOn = false
  }

  private companion object {
    // Numbers for the kinds newer than Android 7: USB headset 22, hearing aid 23, Bluetooth LE headset 26.
    val HEADSETS = listOf(AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, 22, 26, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, 23)
  }
}
