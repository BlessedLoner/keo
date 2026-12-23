package com.heykeo.video

import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.TeeAudioProcessor
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Keeps the sound that passes through as one WAV file (16-bit). */
@OptIn(UnstableApi::class)
internal class WavSink(private val file: File) : TeeAudioProcessor.AudioBufferSink {
  private var out: RandomAccessFile? = null
  private var rate = 0
  private var channels = 0
  private var bytes = 0L

  @Synchronized
  override fun flush(sampleRateHz: Int, channelCount: Int, encoding: Int) {
    rate = sampleRateHz
    channels = channelCount
  }

  @Synchronized
  override fun handleBuffer(buffer: ByteBuffer) {
    val f = out ?: RandomAccessFile(file, "rw").also {
      it.setLength(0)
      it.write(ByteArray(44))
      out = it
    }
    val piece = ByteArray(buffer.remaining())
    buffer.get(piece)
    f.write(piece)
    bytes += piece.size
  }

  /** Writes the header and closes. False when there was no sound at all. */
  @Synchronized
  fun finish(): Boolean {
    val f = out ?: return false
    val head = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    head.put("RIFF".toByteArray()).putInt((36 + bytes).toInt()).put("WAVE".toByteArray())
    head.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(channels.toShort()).putInt(rate)
    head.putInt(rate * channels * 2).putShort((channels * 2).toShort()).putShort(16)
    head.put("data".toByteArray()).putInt(bytes.toInt())
    f.seek(0)
    f.write(head.array())
    f.close()
    out = null
    return bytes > 0
  }
}
