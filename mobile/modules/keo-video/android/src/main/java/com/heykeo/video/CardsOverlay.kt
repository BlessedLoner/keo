package com.heykeo.video

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.ForegroundColorSpan
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BitmapOverlay
import androidx.media3.effect.GlEffect
import androidx.media3.effect.GlShaderProgram
import androidx.media3.effect.OverlayEffect
import kotlin.math.max
import kotlin.math.min

/**
 * Titles and captions drawn over the video. The picture with the words is drawn again only when the
 * words change or move, so most frames cost nothing extra. The same measures are used by the preview
 * (src/screens/reel/Preview.tsx): 88% of the frame wide, the font's own line height.
 */
@OptIn(UnstableApi::class)
private class CardsOverlay(private val cards: List<CardSpec>, private val width: Int, private val height: Int, private val fonts: Map<String, Typeface>) : BitmapOverlay() {
  private var bitmap: Bitmap? = null
  private var shown: List<Int>? = null
  private val moves = cards.map { Keys(it.keys, 6) }
  /** alpha, scale, x, y, turn: of each card showing now, and as last drawn. */
  private val poses = cards.map { floatArrayOf(1f, 1f, 0f, 0f, 0f) }
  private val drawn = cards.map { FloatArray(5) }

  override fun getBitmap(presentationTimeUs: Long): Bitmap {
    val seconds = presentationTimeUs / 1_000_000.0
    val now = cards.indices.filter { cards[it].start <= seconds + 0.001 && seconds < cards[it].end - 0.001 }
    val b = bitmap ?: Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { bitmap = it }
    now.forEach { moves[it].read(seconds - cards[it].zero, poses[it]) }
    if (now != shown || now.any { !poses[it].contentEquals(drawn[it]) }) {
      b.eraseColor(Color.TRANSPARENT)
      val canvas = Canvas(b)
      now.forEach {
        draw(canvas, cards[it], poses[it])
        poses[it].copyInto(drawn[it])
      }
      shown = now
    }
    return b
  }

  private fun draw(canvas: Canvas, card: CardSpec, pose: FloatArray) {
    val (alpha, scale, x, y, turn) = pose
    if (alpha <= 0.004f || scale <= 0.004f) return
    val short = min(width, height)
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      typeface = fonts[card.font] ?: Typeface.DEFAULT_BOLD
      textSize = (short * card.size / 100.0).toFloat()
      color = colorOf(card.color, Color.WHITE)
    }
    val room = (width * 0.88f).toInt()
    val words = SpannableString(card.text)
    val from = card.hlFrom.coerceIn(0, words.length)
    val to = card.hlTo.coerceIn(from, words.length)
    if (to > from) words.setSpan(ForegroundColorSpan(colorOf(card.hlColor, Color.WHITE)), from, to, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    hide(words, card.chars)
    val fill = layout(words, paint, room)

    // Around the middle of the words, which moves.
    if (alpha < 0.996f) canvas.saveLayerAlpha(0f, 0f, width.toFloat(), height.toFloat(), (alpha * 255).toInt()) else canvas.save()
    canvas.translate(width * (0.5f + x), height * (card.y.toFloat() + y))
    canvas.rotate(turn)
    canvas.scale(scale, scale)
    canvas.translate(-room / 2f, -fill.height / 2f)
    if (card.box) {
      var widest = 0f
      for (i in 0 until fill.lineCount) widest = max(widest, fill.getLineWidth(i))
      val padX = paint.textSize * 0.45f
      val padY = paint.textSize * 0.22f
      val box = RectF((room - widest) / 2f - padX, -padY, (room + widest) / 2f + padX, fill.height + padY)
      // Dark letters get a white box, light letters a dark one.
      val dark = Color.luminance(paint.color) < 0.3f
      canvas.drawRoundRect(box, paint.textSize * 0.3f, paint.textSize * 0.3f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = if (dark) Color.argb(235, 255, 255, 255) else Color.argb(190, 0, 0, 0) })
    } else {
      val edge = TextPaint(paint).apply {
        style = Paint.Style.STROKE
        strokeJoin = Paint.Join.ROUND
        strokeWidth = textSize * (if (card.outline) 0.16f else 0.06f)
        color = Color.argb(if (card.outline) 255 else 120, 0, 0, 0)
      }
      layout(SpannableString(card.text).also { hide(it, card.chars) }, edge, room).draw(canvas)
    }
    fill.draw(canvas)
    canvas.restore()
  }

  /** Words that have not come yet keep their place, unseen. */
  private fun hide(words: SpannableString, chars: Int) {
    if (chars in 1 until words.length) words.setSpan(ForegroundColorSpan(Color.TRANSPARENT), chars, words.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
  }

  private fun layout(text: CharSequence, paint: TextPaint, room: Int): StaticLayout =
    StaticLayout.Builder.obtain(text, 0, text.length, paint, room)
      .setAlignment(Layout.Alignment.ALIGN_CENTER)
      .setIncludePad(false)
      .setLineSpacing(0f, 1f)
      .build()

  override fun release() {
    super.release()
    bitmap?.recycle()
    bitmap = null
    shown = null
  }

  private fun colorOf(hex: String, otherwise: Int): Int = try {
    Color.parseColor(hex)
  } catch (e: IllegalArgumentException) {
    otherwise
  }
}

/** The words as a video effect. Each part of the video gets its own drawing, let go when it is done. */
@OptIn(UnstableApi::class)
internal class CardsEffect(private val cards: List<CardSpec>, private val width: Int, private val height: Int, private val fonts: Map<String, Typeface>) : GlEffect {
  override fun toGlShaderProgram(context: Context, useHdr: Boolean): GlShaderProgram =
    OverlayEffect(listOf(CardsOverlay(cards, width, height, fonts))).toGlShaderProgram(context, useHdr)
}
