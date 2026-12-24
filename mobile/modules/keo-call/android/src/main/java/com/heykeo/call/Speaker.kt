package com.heykeo.call

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Keo's voice in a call. One thread and one track play everything in order, so two voices can never be
 * heard together. `hush` stops at once: whatever was playing or waiting is dropped and never comes back.
 */
internal class Speaker {
  private val line: ExecutorService = Executors.newSingleThreadExecutor()
  /** Goes up at every hush: a clip asked for before it is not played. */
  private val turn = AtomicInteger(0)
  private val lock = Any()
  private var track: AudioTrack? = null
  private var rate = 0

  /** Plays a 16-bit mono WAV; `done(true)` when it was heard to its end. */
  fun play(wav: ByteArray, done: (Boolean) -> Unit, failed: (Exception) -> Unit) {
    val mine = turn.get()
    line.execute {
      try {
        done(mine == turn.get() && playNow(wav, mine))
      } catch (e: Exception) {
        failed(e)
      } finally {
        Levels.voice = 0f
      }
    }
  }

  fun hush() {
    synchronized(lock) {
      turn.incrementAndGet()
      try {
        track?.pause()
        track?.flush()
      } catch (_: IllegalStateException) {
        // Not playing.
      }
    }
    Levels.voice = 0f
  }

  fun release() {
    hush()
    line.execute {
      synchronized(lock) {
        track?.release()
        track = null
      }
    }
    line.shutdown()
  }

  private fun playNow(wav: ByteArray, mine: Int): Boolean {
    val (from, to) = dataOf(wav)
    if (to <= from) return true
    val t = trackFor(int32(wav, 24))
    synchronized(lock) {
      if (mine != turn.get()) return false
      t.play()
    }
    val step = rate / 50 * 2 // 20 ms
    // The track counts every frame since it last started or was flushed.
    val before = head(t)
    var at = from
    while (at < to) {
      if (mine != turn.get()) return false
      val end = minOf(at + step, to)
      Levels.voice = Levels.of(wav, at, end)
      // In small non-blocking bites: a blocking write could sit through a hush.
      val n = bite(t, wav, at, end - at, mine)
      if (n < 0) return false
      at += n
      if (at < end) Thread.sleep(10)
    }
    // A buffer of silence behind it: Android holds back sound shorter than its buffer.
    val quiet = ByteArray(t.bufferSizeInFrames * 2)
    var q = 0
    while (q < quiet.size) {
      val n = bite(t, quiet, q, quiet.size - q, mine)
      if (n < 0) return false
      q += n
      if (q < quiet.size) Thread.sleep(10)
    }
    // Wait until it has been heard (never forever: a track can lose its clock when the headset changes).
    val frames = (to - from) / 2L
    val until = System.nanoTime() + 1_500_000_000L
    while (mine == turn.get() && head(t) - before < frames && System.nanoTime() < until) Thread.sleep(10)
    return mine == turn.get()
  }

  /** Hands the track some sound, unless it was hushed (-1): never after the hush has emptied it. */
  private fun bite(t: AudioTrack, data: ByteArray, at: Int, size: Int, mine: Int): Int {
    synchronized(lock) {
      if (mine != turn.get()) return -1
      val n = t.write(data, at, size, AudioTrack.WRITE_NON_BLOCKING)
      if (n < 0) throw IllegalStateException("The phone's speaker stopped ($n).")
      return n
    }
  }

  private fun head(t: AudioTrack): Long = t.playbackHeadPosition.toLong() and 0xffffffffL

  private fun trackFor(wanted: Int): AudioTrack {
    val have = track
    if (have != null && rate == wanted) return have
    track = null
    have?.release()
    val min = AudioTrack.getMinBufferSize(wanted, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
    if (min <= 0) throw IllegalStateException("This phone cannot play Keo's voice at $wanted Hz.")
    val made = AudioTrack(
      AudioAttributes.Builder()
        // The call path: what is played here is what the echo canceller removes from the microphone.
        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build(),
      AudioFormat.Builder()
        .setSampleRate(wanted)
        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .build(),
      maxOf(min, wanted / 5 * 2),
      AudioTrack.MODE_STREAM,
      // A sound session of its own: some phones refuse to play in the microphone's.
      AudioManager.AUDIO_SESSION_ID_GENERATE
    )
    if (made.state != AudioTrack.STATE_INITIALIZED) {
      made.release()
      throw IllegalStateException("The phone's speaker could not be opened.")
    }
    synchronized(lock) { track = made }
    rate = wanted
    return made
  }

  private fun int32(b: ByteArray, at: Int): Int =
    (b[at].toInt() and 0xff) or ((b[at + 1].toInt() and 0xff) shl 8) or ((b[at + 2].toInt() and 0xff) shl 16) or ((b[at + 3].toInt() and 0xff) shl 24)

  /** Where the samples are in the WAV: [from, to), whole samples only. */
  private fun dataOf(b: ByteArray): Pair<Int, Int> {
    if (b.size < 44 || String(b, 0, 4, Charsets.US_ASCII) != "RIFF") throw IllegalArgumentException("Keo's voice came back in a form that cannot be played.")
    var at = 12
    while (at + 8 <= b.size) {
      val size = int32(b, at + 4)
      if (String(b, at, 4, Charsets.US_ASCII) == "data") {
        val from = at + 8
        val to = if (size < 0 || size > b.size - from) b.size else from + size
        return Pair(from, to - (to - from) % 2)
      }
      if (size < 0 || size > b.size) break
      at += 8 + size + size % 2
    }
    throw IllegalArgumentException("Keo's voice came back empty.")
  }
}
