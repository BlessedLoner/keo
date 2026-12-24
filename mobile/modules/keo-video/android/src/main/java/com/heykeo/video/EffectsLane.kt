package com.heykeo.video

import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** The video's sound effects mixed into one WAV as long as the video, one second at a time. */
internal object EffectsLane {
  private const val RATE = 44100

  private class Placed(val sound: FloatArray, val at: Int, val volume: Float)

  fun write(sounds: List<SoundSpec>, seconds: Double, open: (String) -> File, out: File) {
    val read = HashMap<String, FloatArray>()
    val placed = sounds.map { Placed(read.getOrPut(it.uri) { load(open(it.uri)) }, (it.atMs * RATE / 1000).toInt(), it.volume.toFloat()) }
    val total = (seconds * RATE).toInt().coerceAtLeast(1)
    BufferedOutputStream(FileOutputStream(out)).use { f ->
      val head = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
      head.put("RIFF".toByteArray()).putInt(36 + total * 2).put("WAVE".toByteArray())
      head.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(1).putInt(RATE)
      head.putInt(RATE * 2).putShort(2).putShort(16)
      head.put("data".toByteArray()).putInt(total * 2)
      f.write(head.array())
      var from = 0
      while (from < total) {
        val n = minOf(RATE, total - from)
        val mix = FloatArray(n)
        for (p in placed) {
          val a = maxOf(from, p.at)
          val b = minOf(from + n, p.at + p.sound.size)
          for (i in a until b) mix[i - from] += p.sound[i - p.at] * p.volume
        }
        val bytes = ByteBuffer.allocate(n * 2).order(ByteOrder.LITTLE_ENDIAN)
        for (v in mix) bytes.putShort((v.coerceIn(-1f, 1f) * 32767).toInt().toShort())
        f.write(bytes.array())
        from += n
      }
    }
  }

  /** One of Keo's own effects: 16-bit, one channel, 44.1 kHz (mobile/assets/sfx). */
  private fun load(file: File): FloatArray {
    val b = ByteBuffer.wrap(file.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
    var at = 12
    while (at + 8 <= b.limit()) {
      val size = b.getInt(at + 4)
      if (b.get(at).toInt() == 'd'.code && b.get(at + 1).toInt() == 'a'.code && b.get(at + 2).toInt() == 't'.code) {
        val n = minOf(size, b.limit() - at - 8) / 2
        return FloatArray(n) { b.getShort(at + 8 + it * 2) / 32768f }
      }
      if (size < 0) break
      at += 8 + size + size % 2
    }
    throw IllegalArgumentException("A sound effect could not be read.")
  }
}
