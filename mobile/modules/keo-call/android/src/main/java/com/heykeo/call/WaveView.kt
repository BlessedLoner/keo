package com.heykeo.call

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Shader
import android.os.SystemClock
import android.provider.Settings
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.PI
import kotlin.math.pow
import kotlin.math.sin

/**
 * The call's wave: ribbons of light that move with the real sound (the user's while Keo listens, Keo's
 * while it talks). The same drawing as the PC's: src/renderer/src/presence/voiceWave.ts.
 */
class WaveView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var mood: String = "idle"
    set(value) {
      field = value
      // The screen stays on during a call, not on the Call tab.
      keepScreenOn = value != "idle"
      invalidate()
    }
  /** Loudness of sound played outside a call (a voice's sample). */
  @Volatile var level = 0f

  private val want = Array(4) { FloatArray(3) { 200f } }
  private val now = Array(4) { FloatArray(3) { 200f } }
  private var first = true
  private var amp = 0.1f
  private var phase = 0f
  private var last = 0L
  private val path = Path()
  /** Each ribbon's light, made again only when its colours or the width change. */
  private val lights = arrayOfNulls<LinearGradient>(4)
  private val lightOf = Array(4) { IntArray(3) }
  private val edge = FloatArray(STEPS + 1) { i -> sin(PI * i / STEPS).pow(1.6).toFloat() }
  private val density = resources.displayMetrics.density
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    strokeJoin = Paint.Join.MITER
    xfermode = PorterDuffXfermode(PorterDuff.Mode.ADD)
  }
  /** The phone's "remove animations" setting. */
  private val still = Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

  init {
    setWillNotDraw(false)
  }

  fun setColors(colors: IntArray) {
    for (i in 0 until minOf(4, colors.size)) {
      want[i][0] = ((colors[i] shr 16) and 0xff).toFloat()
      want[i][1] = ((colors[i] shr 8) and 0xff).toFloat()
      want[i][2] = (colors[i] and 0xff).toFloat()
    }
    if (first) for (i in 0 until 4) want[i].copyInto(now[i])
    first = false
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val t = SystemClock.uptimeMillis()
    val dt = if (last == 0L) 0.016f else ((t - last) / 1000f).coerceIn(0.001f, 0.05f)
    last = t
    val target = when (mood) {
      "speaking" -> 0.22f + maxOf(Levels.voice, level) * 0.95f
      "listening" -> 0.14f + Levels.mic * 0.9f
      "thinking" -> 0.2f + 0.06f * sin(phase * 2f)
      "muted" -> 0.03f
      else -> 0.1f
    }
    // Up quickly with the voice, down gently.
    amp += (target - amp) * (1f - Math.exp((-dt * (if (target > amp) 16f else 6f)).toDouble()).toFloat())
    phase += dt * (if (mood == "thinking") 1.9f else 1f + amp * 1.1f)
    val dim = if (mood == "muted") 0.35f else 1f
    for (i in 0 until 4) for (k in 0 until 3) now[i][k] += (want[i][k] - now[i][k]) * minOf(1f, dt * 3f)

    val w = width.toFloat()
    val mid = height / 2f
    // Never quite flat, and never out of its box (the two sines add up to 1.45).
    val reach = height * 0.33f * (amp + 0.04f).coerceAtMost(1f)
    for (r in 0 until 4) {
      paint.shader = light(r)
      // The body.
      path.rewind()
      for (i in 0..STEPS) if (i == 0) path.moveTo(0f, yAt(r, 1f, 0, mid, reach)) else path.lineTo(w * i / STEPS, yAt(r, 1f, i, mid, reach))
      for (i in STEPS downTo 0) path.lineTo(w * i / STEPS, yAt(r, 0f, i, mid, reach))
      path.close()
      paint.style = Paint.Style.FILL
      paint.alpha = (0.2f * dim * 255).toInt()
      canvas.drawPath(path, paint)
      // Its threads, then the bright crest with its glow.
      paint.style = Paint.Style.STROKE
      for (l in 0 until LINES) {
        val k = l / (LINES - 1f)
        path.rewind()
        for (i in 0..STEPS) if (i == 0) path.moveTo(0f, yAt(r, k, 0, mid, reach)) else path.lineTo(w * i / STEPS, yAt(r, k, i, mid, reach))
        if (l < LINES - 1) stroke(canvas, (0.1f + 0.25f * k) * dim, 1f)
        else {
          stroke(canvas, 0.07f * dim, 16f)
          stroke(canvas, 0.16f * dim, 7f)
          stroke(canvas, 0.95f * dim, 2.2f)
        }
      }
    }
    if (!still) postInvalidateOnAnimation()
  }

  private fun yAt(r: Int, k: Float, i: Int, mid: Float, reach: Float): Float {
    val u = i / STEPS.toFloat()
    val s = sin(u * (5f + r * 1.3f) + phase * (1.1f + r * 0.32f) + r * 1.9f + k * 0.9f) + 0.45f * sin(u * (10f + r) - phase * 1.7f + k * 1.6f)
    return mid + edge[i] * reach * s * (0.35f + 0.65f * k)
  }

  private fun stroke(canvas: Canvas, alpha: Float, dp: Float) {
    paint.alpha = (alpha * 255).toInt()
    paint.strokeWidth = density * dp
    canvas.drawPath(path, paint)
  }

  private fun rgb(c: FloatArray): Int = Color.rgb(c[0].toInt().coerceIn(0, 255), c[1].toInt().coerceIn(0, 255), c[2].toInt().coerceIn(0, 255))

  /** Its own colour, the next one's in the middle, and nothing at the ends. */
  private fun light(r: Int): LinearGradient? {
    val a = rgb(now[r])
    val b = rgb(now[(r + 1) % 4])
    val was = lightOf[r]
    if (lights[r] == null || was[0] != a || was[1] != b || was[2] != width) {
      val none = a and 0x00ffffff
      lights[r] = LinearGradient(0f, 0f, width.toFloat().coerceAtLeast(1f), 0f, intArrayOf(none, a, b, a, none), floatArrayOf(0f, 0.22f, 0.55f, 0.8f, 1f), Shader.TileMode.CLAMP)
      was[0] = a
      was[1] = b
      was[2] = width
    }
    return lights[r]
  }

  private companion object {
    const val STEPS = 96
    const val LINES = 7
  }
}
