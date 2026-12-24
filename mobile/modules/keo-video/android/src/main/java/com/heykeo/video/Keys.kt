package com.heykeo.video

/**
 * Numbers over time, as src/lib/reelMotion.ts makes them: one flat list of (seconds, value, value, …),
 * `size` numbers each. Between two of them the values go in a straight line (readKeys there).
 */
internal class Keys(private val flat: List<Double>, private val size: Int) {
  private val count = flat.size / size
  val isEmpty: Boolean
    get() = count == 0

  /** Where the last answer was found: time only goes forward while a video is made. */
  private var at = 0

  /** Writes the values at `t` into `out` (size - 1 of them). */
  fun read(t: Double, out: FloatArray) {
    if (count == 0) return
    if (time(at) > t) at = 0
    while (at < count - 1 && time(at + 1) <= t) at++
    val a = at * size
    if (at == count - 1 || t <= time(at)) {
      for (i in 0 until size - 1) out[i] = flat[a + 1 + i].toFloat()
      return
    }
    val b = a + size
    val k = (t - flat[a]) / (flat[b] - flat[a])
    for (i in 0 until size - 1) out[i] = (flat[a + 1 + i] + (flat[b + 1 + i] - flat[a + 1 + i]) * k).toFloat()
  }

  private fun time(i: Int): Double = flat[i * size]
}
