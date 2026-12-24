package com.heykeo.video

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer

/**
 * The music's volume over the whole video: down while someone speaks, gone at the end. The count goes
 * on when the song plays again from its start (Media3 only flushes this step then, so a flush is not
 * a new beginning here).
 */
@OptIn(UnstableApi::class)
internal class Loudness(keys: List<Double>) : BaseAudioProcessor() {
  private val line = Keys(keys, 2)
  private val gain = floatArrayOf(1f)
  private var frames = 0L

  override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
    if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT) throw AudioProcessor.UnhandledAudioFormatException(inputAudioFormat)
    return inputAudioFormat
  }

  override fun queueInput(inputBuffer: ByteBuffer) {
    val channels = inputAudioFormat.channelCount
    val count = inputBuffer.remaining() / inputAudioFormat.bytesPerFrame
    val out = replaceOutputBuffer(count * inputAudioFormat.bytesPerFrame)
    for (i in 0 until count) {
      // A new volume every 32 samples is far finer than can be heard.
      if (i % 32 == 0) line.read((frames + i).toDouble() / inputAudioFormat.sampleRate, gain)
      for (c in 0 until channels) out.putShort((inputBuffer.short * gain[0]).toInt().coerceIn(-32768, 32767).toShort())
    }
    frames += count
    out.flip()
  }
}
