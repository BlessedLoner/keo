package com.heykeo.video

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import java.io.File
import java.io.FileOutputStream
import kotlin.math.abs

/**
 * A quick look at many moments of clips and photos: how bright, sharp and different from the one before
 * each is, and all of them on one numbered sheet for Keo's AI to look at.
 */
internal object Looker {
  private const val COLUMNS = 5
  private const val CELL = 180

  fun look(context: Context, moments: List<MomentSpec>, first: Int, sheet: File, open: (String) -> File): List<Map<String, Double>> {
    val rows = (moments.size + COLUMNS - 1) / COLUMNS
    val page = Bitmap.createBitmap(COLUMNS * CELL, maxOf(1, rows) * CELL, Bitmap.Config.RGB_565)
    val canvas = Canvas(page)
    canvas.drawColor(Color.BLACK)
    val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    val out = ArrayList<Map<String, Double>>()
    var reader: MediaMetadataRetriever? = null
    var reading = ""
    var before: FloatArray? = null
    try {
      moments.forEachIndexed { i, m ->
        if (m.uri != reading) {
          reader?.release()
          reader = null
          before = null
          reading = m.uri
          if (!m.photo) reader = MediaMetadataRetriever().also { it.setDataSource(context, Uri.parse(m.uri)) }
        }
        val pic = try {
          if (m.photo) small(open(m.uri)) else frame(reader!!, (m.atMs * 1000).toLong())
        } catch (e: RuntimeException) {
          null
        }
        if (pic == null) {
          out.add(mapOf("bright" to 0.0, "sharp" to 0.0, "change" to 0.0))
          return@forEachIndexed
        }
        val x = (i % COLUMNS) * CELL
        val y = (i / COLUMNS) * CELL
        val k = minOf((CELL - 4f) / pic.width, (CELL - 4f) / pic.height)
        val w = (pic.width * k).toInt()
        val h = (pic.height * k).toInt()
        canvas.drawBitmap(pic, null, Rect(x + (CELL - w) / 2, y + (CELL - h) / 2, x + (CELL + w) / 2, y + (CELL + h) / 2), paint)
        paint.color = Color.BLACK
        canvas.drawRect(x.toFloat(), y.toFloat(), x + 34f, y + 24f, paint)
        paint.color = Color.YELLOW
        paint.textSize = 20f
        canvas.drawText("${first + i}", x + 4f, y + 19f, paint)

        val now = greys(pic)
        pic.recycle()
        var sum = 0f
        var edges = 0f
        var moved = 0f
        for (gy in 0 until SIDE) for (gx in 0 until SIDE) {
          val v = now[gy * SIDE + gx]
          sum += v
          if (gx > 0 && gy > 0) edges += abs(v - now[gy * SIDE + gx - 1]) + abs(v - now[(gy - 1) * SIDE + gx])
          before?.let { moved += abs(v - it[gy * SIDE + gx]) }
        }
        val n = (SIDE * SIDE).toDouble()
        out.add(mapOf("bright" to sum / n, "sharp" to edges / n / 2, "change" to moved / n))
        before = now
      }
    } finally {
      reader?.release()
    }
    FileOutputStream(sheet).use { page.compress(Bitmap.CompressFormat.JPEG, 78, it) }
    page.recycle()
    return out
  }

  private const val SIDE = 64

  private fun greys(pic: Bitmap): FloatArray {
    val s = Bitmap.createScaledBitmap(pic, SIDE, SIDE, true)
    val px = IntArray(SIDE * SIDE)
    s.getPixels(px, 0, SIDE, 0, 0, SIDE, SIDE)
    if (s !== pic) s.recycle()
    return FloatArray(px.size) { (Color.red(px[it]) * 0.299f + Color.green(px[it]) * 0.587f + Color.blue(px[it]) * 0.114f) / 255f }
  }

  private fun frame(r: MediaMetadataRetriever, us: Long): Bitmap? =
    if (Build.VERSION.SDK_INT >= 27) r.getScaledFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 240, 240)
    else r.getFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)

  private fun small(file: File): Bitmap? {
    val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, size)
    var k = 1
    while (maxOf(size.outWidth, size.outHeight) / (k * 2) >= 240) k *= 2
    return BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = k })
  }
}
