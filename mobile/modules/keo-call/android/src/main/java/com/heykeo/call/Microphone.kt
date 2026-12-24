package com.heykeo.call

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.NoiseSuppressor

/** The user's voice in a call: the phone's call microphone, with its echo canceller and noise filter on. */
internal class Microphone(private val heard: (ByteArray) -> Unit, private val lost: () -> Unit) {
  private var recorder: AudioRecord? = null
  private val effects = mutableListOf<AudioEffect>()
  @Volatile private var on = false
  @Volatile var muted = false

  var echoCanceller = false
    private set

  @SuppressLint("MissingPermission") // Asked for by the app before a call starts.
  fun start() {
    val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    val r = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, FRAME * 4))
    if (r.state != AudioRecord.STATE_INITIALIZED) {
      r.release()
      throw IllegalStateException("The microphone could not be opened. Another app may be using it.")
    }
    recorder = r
    if (AcousticEchoCanceler.isAvailable()) add(AcousticEchoCanceler.create(r.audioSessionId))?.let { echoCanceller = true }
    if (NoiseSuppressor.isAvailable()) add(NoiseSuppressor.create(r.audioSessionId))
    r.startRecording()
    if (r.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
      stop()
      r.release()
      throw IllegalStateException("The microphone is busy. Another app may be using it.")
    }
    on = true
    Thread({
      try {
        listen(r)
      } finally {
        // Let go by the thread that reads it, never while it is being read.
        r.release()
      }
    }, "keo-call-mic").start()
  }

  fun stop() {
    on = false
    Levels.mic = 0f
    val r = recorder ?: return
    recorder = null
    effects.forEach { it.release() }
    effects.clear()
    try {
      r.stop()
    } catch (_: IllegalStateException) {
      // Never started.
    }
  }

  private fun <T : AudioEffect> add(effect: T?): T? {
    if (effect == null) return null
    effect.enabled = true
    effects.add(effect)
    return effect
  }

  private fun listen(r: AudioRecord) {
    val buf = ByteArray(FRAME)
    var have = 0
    while (on) {
      val n = try {
        r.read(buf, have, FRAME - have)
      } catch (_: IllegalStateException) {
        -1
      }
      if (n < 0) {
        if (on) lost()
        return
      }
      have += n
      if (have < FRAME) continue
      have = 0
      Levels.mic = if (muted) 0f else Levels.of(buf, 0, FRAME)
      if (!muted && on) heard(buf.copyOf())
    }
  }

  private companion object {
    const val RATE = 16000
    /** 100 ms. */
    const val FRAME = 3200
  }
}
