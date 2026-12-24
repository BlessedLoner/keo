package com.heykeo.video

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Typeface
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.ChannelMixingAudioProcessor
import androidx.media3.common.audio.ChannelMixingMatrix
import androidx.media3.common.audio.SonicAudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.effect.SpeedChangeEffect
import androidx.media3.exoplayer.audio.TeeAudioProcessor
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream

/**
 * Keo's video maker on Android: clips, photos, words and music into one MP4 with the phone's own
 * video hardware (Media3). One job at a time; `progress` events carry the real percentage.
 */
@OptIn(UnstableApi::class)
class KeoVideoModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val main = Handler(Looper.getMainLooper())

  /** The job being done: everything about it is touched on the main thread only. */
  private class Job(val transformer: Transformer, val promise: Promise, val out: File)

  private var job: Job? = null

  override fun definition() = ModuleDefinition {
    Name("KeoVideo")
    Events("progress")

    /** A video's or song's length, size on screen, and whether it has sound. */
    AsyncFunction("probe") { uri: String ->
      withRetriever(uri) { r ->
        val turned = (r.number(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) ?: 0L) % 180L != 0L
        val w = r.number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH) ?: 0L
        val h = r.number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT) ?: 0L
        mapOf(
          "seconds" to (r.number(MediaMetadataRetriever.METADATA_KEY_DURATION) ?: 0L) / 1000.0,
          "width" to (if (turned) h else w).toDouble(),
          "height" to (if (turned) w else h).toDouble(),
          "hasVideo" to (r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes"),
          "hasSound" to (r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes")
        )
      }
    }

    /** A small picture of a video at a moment, written to `out` (JPEG). */
    AsyncFunction("thumb") { uri: String, atMs: Double, out: String ->
      withRetriever(uri) { r ->
        val us = (atMs * 1000).toLong()
        val frame = (
          if (Build.VERSION.SDK_INT >= 27) r.getScaledFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 240, 240)
          else r.getFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
          ) ?: throw IllegalStateException("No picture could be read from this video.")
        FileOutputStream(fileOf(out)).use { frame.compress(Bitmap.CompressFormat.JPEG, 80, it) }
        frame.recycle()
        out
      }
    }

    /** A photo (any kind the phone can show) as an upright JPEG no bigger than `maxSide`, written to `out`. */
    AsyncFunction("photo") { uri: String, maxSide: Int, out: String ->
      val file = fileOf(uri)
      val bitmap = if (Build.VERSION.SDK_INT >= 28) {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
          val k = maxSide.toDouble() / maxOf(info.size.width, info.size.height)
          if (k < 1) decoder.setTargetSize(maxOf(1, (info.size.width * k).toInt()), maxOf(1, (info.size.height * k).toInt()))
          decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
      } else {
        BitmapFactory.decodeFile(file.path) ?: throw IllegalStateException("This photo could not be read.")
      }
      FileOutputStream(fileOf(out)).use { bitmap.compress(Bitmap.CompressFormat.JPEG, 85, it) }
      val made = mapOf("width" to bitmap.width.toDouble(), "height" to bitmap.height.toDouble())
      bitmap.recycle()
      made
    }

    /** The sound of a part of a video as a small WAV (mono, 16 kHz), for captions. False: no sound in it. */
    AsyncFunction("sound") { uri: String, fromMs: Double, toMs: Double, out: String, promise: Promise ->
      val wav = fileOf(out)
      val sink = WavSink(wav)
      val item = EditedMediaItem.Builder(clipped(uri, fromMs, toMs))
        .setRemoveVideo(true)
        .setEffects(Effects(listOf(mix(1, 1f), SonicAudioProcessor().apply { setOutputSampleRateHz(16_000) }, TeeAudioProcessor(sink)), emptyList()))
        .build()
      val composition = Composition.Builder(EditedMediaItemSequence.withAudioFrom(listOf(item))).build()
      val m4a = File(wav.parentFile, "${wav.name}.m4a")
      start(composition, m4a, promise, told = false) {
        m4a.delete()
        sink.finish()
      }
    }.runOnQueue(Queues.MAIN)

    /** The video's sound effects mixed into one sound as long as the video, written to `out` (WAV). */
    AsyncFunction("lane") { sounds: List<SoundSpec>, seconds: Double, out: String ->
      EffectsLane.write(sounds, seconds, ::fileOf, fileOf(out))
    }

    /** Looks at moments of clips and photos: [{bright, sharp, change}], and a sheet of them numbered from `first` (JPEG) at `sheet`. */
    AsyncFunction("look") { moments: List<MomentSpec>, first: Int, sheet: String ->
      Looker.look(context, moments, first, fileOf(sheet), ::fileOf)
    }

    AsyncFunction("make") { spec: ReelSpec, promise: Promise ->
      val out = fileOf(spec.out)
      start(compose(spec), out, promise, told = true) { result ->
        mapOf("uri" to spec.out, "seconds" to result.approximateDurationMs / 1000.0, "bytes" to out.length().toDouble(), "width" to result.width, "height" to result.height)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancel") {
      stop("CANCELLED", "Stopped.")
    }.runOnQueue(Queues.MAIN)

    OnDestroy {
      // Nobody is left to answer: only stop the work.
      main.post {
        clear()?.let {
          it.transformer.cancel()
          it.out.delete()
        }
      }
    }
  }

  // -- one job --------------------------------------------------------------------------------------

  private fun start(composition: Composition, out: File, promise: Promise, told: Boolean, done: (ExportResult) -> Any?) {
    if (job != null) return promise.reject("BUSY", "Keo is still working on another video.", null)
    out.parentFile?.mkdirs()
    val transformer = Transformer.Builder(context)
      .setVideoMimeType(MimeTypes.VIDEO_H264)
      .setAudioMimeType(MimeTypes.AUDIO_AAC)
      .addListener(object : Transformer.Listener {
        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
          val j = clear() ?: return
          try {
            j.promise.resolve(done(exportResult))
          } catch (e: Exception) {
            j.promise.reject("FAILED", e.message ?: "The file could not be finished.", e)
          }
        }

        override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
          val j = clear() ?: return
          j.out.delete()
          j.promise.reject(codeOf(exportException), "${exportException.errorCodeName}: ${exportException.cause?.message ?: exportException.message}", exportException)
        }
      })
      .build()
    job = Job(transformer, promise, out)
    keepScreenOn(true)
    try {
      transformer.start(composition, out.absolutePath)
      if (told) main.postDelayed(progress, 300)
    } catch (e: Exception) {
      clear()
      promise.reject("FAILED", e.message ?: "The video could not be started.", e)
    }
  }

  private val progress = object : Runnable {
    private val holder = ProgressHolder()

    override fun run() {
      val j = job ?: return
      if (j.transformer.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) sendEvent("progress", mapOf("percent" to holder.progress))
      main.postDelayed(this, 400)
    }
  }

  private fun clear(): Job? {
    main.removeCallbacks(progress)
    keepScreenOn(false)
    return job.also { job = null }
  }

  private fun stop(code: String, message: String) {
    val j = clear() ?: return
    j.transformer.cancel()
    j.out.delete()
    j.promise.reject(code, message, null)
  }

  /** The screen stays on while a video is made (Android slows down apps when it goes off). */
  private fun keepScreenOn(on: Boolean) {
    val window = appContext.currentActivity?.window ?: return
    if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  private fun codeOf(e: ExportException): String = when (e.errorCode) {
    ExportException.ERROR_CODE_ENCODER_INIT_FAILED,
    ExportException.ERROR_CODE_ENCODING_FAILED,
    ExportException.ERROR_CODE_ENCODING_FORMAT_UNSUPPORTED,
    ExportException.ERROR_CODE_VIDEO_FRAME_PROCESSING_FAILED -> "ENCODER"
    ExportException.ERROR_CODE_DECODER_INIT_FAILED,
    ExportException.ERROR_CODE_DECODING_FAILED,
    ExportException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED -> "DECODER"
    ExportException.ERROR_CODE_IO_FILE_NOT_FOUND -> "MISSING"
    else -> "FAILED"
  }

  // -- the video ------------------------------------------------------------------------------------

  private fun compose(spec: ReelSpec): Composition {
    require(spec.clips.isNotEmpty()) { "There are no clips." }
    val items = spec.clips.map { clip(it, spec) }
    val sound = spec.clips.any { !it.photo && it.volume > 0 }
    // Clips without sound get silence, so the ones after them stay in time.
    val sequences = mutableListOf(if (sound) EditedMediaItemSequence.withAudioAndVideoFrom(items) else EditedMediaItemSequence.withVideoFrom(items))
    spec.music?.let { sequences.add(music(it)) }
    spec.lane?.let {
      val lane = EditedMediaItem.Builder(MediaItem.fromUri(Uri.parse(it))).setRemoveVideo(true).setEffects(Effects(listOf(mix(2, 1f)), emptyList())).build()
      sequences.add(EditedMediaItemSequence.withAudioFrom(listOf(lane)))
    }
    val builder = Composition.Builder(sequences)
    if (spec.cards.isNotEmpty()) builder.setEffects(Effects(emptyList(), listOf<Effect>(CardsEffect(spec.cards, spec.width, spec.height, spec.fonts.mapValues { typeface(it.value) }))))
    // Phones film in HDR; the finished video is normal colour, which plays everywhere.
    if (Build.VERSION.SDK_INT >= 29) builder.setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
    return builder.build()
  }

  private fun clip(c: ClipSpec, spec: ReelSpec): EditedMediaItem {
    val layout = if (c.fill) Presentation.LAYOUT_SCALE_TO_FIT_WITH_CROP else Presentation.LAYOUT_SCALE_TO_FIT
    val frame = mutableListOf<Effect>(Presentation.createForWidthAndHeight(spec.width, spec.height, layout))
    if (c.keys.isNotEmpty() || c.look.isNotEmpty()) frame.add(MoveEffect(c.keys, c.look))
    if (c.photo) {
      val item = MediaItem.Builder().setUri(Uri.parse(c.uri)).setImageDurationMs((c.toMs - c.fromMs).toLong()).build()
      return EditedMediaItem.Builder(item).setFrameRate(30).setEffects(Effects(emptyList(), frame)).build()
    }
    val sound = mutableListOf(mix(2, c.volume.toFloat()))
    val picture = mutableListOf<Effect>()
    if (c.speed != 1.0) {
      // Not EditedMediaItem.setSpeed: in Media3 1.9 its picture waits for the sound step (a video with no
      // sound at all would never finish) and it does not count from where the clip starts. The voice keeps
      // its pitch. A muted clip has it too: the silence in its place must get shorter with the picture.
      picture.add(SpeedChangeEffect(c.speed.toFloat()))
      sound.add(SonicAudioProcessor().apply { setSpeed(c.speed.toFloat()) })
    }
    return EditedMediaItem.Builder(clipped(c.uri, c.fromMs, c.toMs))
      .setRemoveAudio(c.volume <= 0)
      .setEffects(Effects(sound, picture + frame))
      .build()
  }

  private fun music(m: MusicSpec): EditedMediaItemSequence {
    val item = EditedMediaItem.Builder(clipped(m.uri, m.fromMs, m.toMs))
      .setRemoveVideo(true)
      .setEffects(Effects(listOf(mix(2, 1f), Loudness(m.keys)), emptyList()))
      .build()
    // Plays again from its start when the video is longer, and ends with the video.
    return EditedMediaItemSequence.Builder(setOf(C.TRACK_TYPE_AUDIO)).addItem(item).setIsLooping(true).build()
  }

  private fun clipped(uri: String, fromMs: Double, toMs: Double?): MediaItem {
    val part = MediaItem.ClippingConfiguration.Builder().setStartPositionMs(fromMs.toLong())
    if (toMs != null) part.setEndPositionMs(toMs.toLong())
    return MediaItem.Builder().setUri(Uri.parse(uri)).setClippingConfiguration(part.build()).build()
  }

  /** Any sound into `channels` channels, at a volume. */
  private fun mix(channels: Int, volume: Float): AudioProcessor = ChannelMixingAudioProcessor().apply {
    for (n in 1..2) putChannelMixingMatrix(ChannelMixingMatrix.createForConstantGain(n, channels).scaleBy(volume))
    for (n in 3..6) putChannelMixingMatrix(ChannelMixingMatrix.createForConstantPower(n, channels).scaleBy(volume))
  }

  private fun typeface(font: String): Typeface = try {
    Typeface.createFromFile(fileOf(font))
  } catch (e: RuntimeException) {
    Typeface.DEFAULT_BOLD
  }

  // -- files ----------------------------------------------------------------------------------------

  private fun fileOf(uri: String): File = File(requireNotNull(Uri.parse(uri).path) { "Not a file: $uri" })

  private fun MediaMetadataRetriever.number(key: Int): Long? = extractMetadata(key)?.toLongOrNull()

  private fun <T> withRetriever(uri: String, use: (MediaMetadataRetriever) -> T): T {
    val r = MediaMetadataRetriever()
    try {
      r.setDataSource(context, Uri.parse(uri))
      return use(r)
    } finally {
      r.release()
    }
  }
}
