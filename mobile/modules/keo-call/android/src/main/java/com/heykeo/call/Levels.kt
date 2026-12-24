package com.heykeo.call

/** How loud the microphone and Keo's voice are now (0..1): written by the sound threads, read by the wave. */
internal object Levels {
  @Volatile var mic = 0f
  @Volatile var voice = 0f

  /** Loudness of 16-bit little-endian samples in `data[from, to)`. */
  fun of(data: ByteArray, from: Int, to: Int): Float {
    var sum = 0.0
    var n = 0
    var i = from
    while (i + 1 < to) {
      val v = ((data[i + 1].toInt() shl 8) or (data[i].toInt() and 0xff)) / 32768.0
      sum += v * v
      n++
      i += 2
    }
    return if (n == 0) 0f else (Math.sqrt(sum / n) * 5.0).coerceIn(0.0, 1.0).toFloat()
  }
}
