package com.heykeo.video

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.VideoFrameProcessingException
import androidx.media3.common.util.GlProgram
import androidx.media3.common.util.GlUtil
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BaseGlShaderProgram
import androidx.media3.effect.GlEffect
import androidx.media3.effect.GlShaderProgram
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/**
 * A clip's camera move, its half of the change to the next clip, and its colours, drawn by the phone's
 * graphics chip. What to do when is decided in src/lib/reelMotion.ts; the preview uses the same numbers.
 */
@OptIn(UnstableApi::class)
internal class MoveEffect(private val keys: List<Double>, private val look: List<Double>) : GlEffect {
  override fun toGlShaderProgram(context: Context, useHdr: Boolean): GlShaderProgram = MoveProgram(useHdr, Keys(keys, 8), look)
}

@OptIn(UnstableApi::class)
private class MoveProgram(useHdr: Boolean, private val keys: Keys, private val look: List<Double>) : BaseGlShaderProgram(useHdr, 1) {
  private val gl: GlProgram = try {
    GlProgram(VERTEX, FRAGMENT)
  } catch (e: GlUtil.GlException) {
    throw VideoFrameProcessingException(e)
  }

  /** The first picture's time: the keys are counted from where this clip starts. */
  private var firstUs = Long.MIN_VALUE
  private var aspect = 1f

  /** zoom, x, y, turn, blur, light, split */
  private val pose = floatArrayOf(1f, 0f, 0f, 0f, 0f, 1f, 0f)

  init {
    gl.setBufferAttribute("aFramePosition", GlUtil.getNormalizedCoordinateBounds(), GlUtil.HOMOGENEOUS_COORDINATE_VECTOR_SIZE)
  }

  override fun configure(inputWidth: Int, inputHeight: Int): Size {
    aspect = inputWidth.toFloat() / inputHeight
    return Size(inputWidth, inputHeight)
  }

  override fun drawFrame(inputTexId: Int, presentationTimeUs: Long) {
    if (firstUs == Long.MIN_VALUE) firstUs = presentationTimeUs
    keys.read((presentationTimeUs - firstUs) / 1_000_000.0, pose)
    val (zoom, x, y, turn, blur) = pose
    val light = pose[5]
    val split = pose[6]
    val angle = Math.toRadians(turn.toDouble())
    // A picture that flies sideways or up smears that way; otherwise it smears out from the middle.
    val sideways = abs(x) > 0.02f && abs(x) >= abs(y)
    val upward = !sideways && abs(y) > 0.02f
    try {
      gl.use()
      gl.setSamplerTexIdUniform("uTex", inputTexId, 0)
      gl.setFloatUniform("uAspect", aspect)
      gl.setFloatUniform("uZoom", zoom.coerceAtLeast(0.01f))
      gl.setFloatsUniform("uShift", floatArrayOf(x, -y))
      gl.setFloatsUniform("uTurn", floatArrayOf(cos(angle).toFloat(), sin(angle).toFloat()))
      gl.setFloatsUniform("uSmear", floatArrayOf(if (sideways) blur * 0.3f else 0f, if (upward) blur * 0.3f else 0f))
      gl.setFloatUniform("uRadial", if (sideways || upward) 0f else blur * 0.3f)
      gl.setFloatUniform("uSoft", if (sideways || upward) 0f else blur * 0.03f)
      gl.setFloatUniform("uLight", light)
      gl.setFloatUniform("uSplit", split * 0.02f)
      val on = look.size == 7
      gl.setFloatsUniform("uGrade", if (on) floatArrayOf(look[0].toFloat(), look[1].toFloat(), look[2].toFloat()) else floatArrayOf(1f, 1f, 1f))
      gl.setFloatsUniform("uTint", if (on) floatArrayOf(look[3].toFloat(), look[4].toFloat(), look[5].toFloat(), look[6].toFloat()) else FloatArray(4))
      gl.bindAttributesAndUniforms()
      android.opengl.GLES20.glDrawArrays(android.opengl.GLES20.GL_TRIANGLE_STRIP, 0, 4)
      GlUtil.checkGlError()
    } catch (e: GlUtil.GlException) {
      throw VideoFrameProcessingException(e, presentationTimeUs)
    }
  }

  override fun release() {
    super.release()
    try {
      gl.delete()
    } catch (e: GlUtil.GlException) {
      throw VideoFrameProcessingException(e)
    }
  }

  private companion object {
    const val VERTEX = """
      attribute vec4 aFramePosition;
      varying vec2 vAt;
      void main() {
        gl_Position = aFramePosition;
        vAt = aFramePosition.xy * 0.5;
      }
    """

    // vAt: the middle is 0,0 and up is positive. Outside the picture it is mirrored, never black.
    const val FRAGMENT = """
      precision highp float;
      uniform sampler2D uTex;
      uniform float uAspect;
      uniform float uZoom;
      uniform vec2 uShift;
      uniform vec2 uTurn;
      uniform vec2 uSmear;
      uniform float uRadial;
      uniform float uSoft;
      uniform float uLight;
      uniform float uSplit;
      uniform vec3 uGrade;
      uniform vec4 uTint;
      varying vec2 vAt;

      vec3 pic(vec2 p) {
        vec2 uv = 1.0 - abs(mod(p + 0.5, 2.0) - 1.0);
        return texture2D(uTex, uv).rgb;
      }

      vec3 split(vec2 p) {
        if (uSplit < 0.0005) return pic(p);
        return vec3(pic(p + vec2(uSplit, 0.0)).r, pic(p).g, pic(p - vec2(uSplit, 0.0)).b);
      }

      void main() {
        vec2 p = vAt - uShift;
        p.x *= uAspect;
        p = vec2(uTurn.x * p.x - uTurn.y * p.y, uTurn.y * p.x + uTurn.x * p.y);
        p.x /= uAspect;
        p /= uZoom;
        vec3 c;
        if (uSmear.x + uSmear.y + uRadial + uSoft < 0.002) {
          c = split(p);
        } else {
          c = vec3(0.0);
          for (int i = 0; i < 16; i++) {
            float k = (float(i) + 0.5) / 16.0 - 0.5;
            float a = float(i) * 2.39996;
            vec2 disc = vec2(cos(a) / uAspect, sin(a)) * sqrt((float(i) + 0.5) / 16.0) * uSoft;
            c += split(p + uSmear * k + p * uRadial * k + disc);
          }
          c /= 16.0;
        }
        c = clamp(c * uGrade.x, 0.0, 1.0);
        c = clamp((c - 0.5) * uGrade.y + 0.5, 0.0, 1.0);
        c = clamp(mix(vec3(dot(c, vec3(0.213, 0.715, 0.072))), c, uGrade.z), 0.0, 1.0);
        c = mix(c, uTint.rgb, uTint.a);
        c = uLight <= 1.0 ? c * uLight : mix(c, vec3(1.0), uLight - 1.0);
        gl_FragColor = vec4(c, 1.0);
      }
    """
  }
}
