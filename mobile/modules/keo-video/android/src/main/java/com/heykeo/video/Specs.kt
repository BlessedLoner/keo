package com.heykeo.video

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** The video to make, as src/lib/reel.ts (exportSpec) describes it. */
class ReelSpec : Record {
  @Field val width: Int = 1080
  @Field val height: Int = 1920
  @Field val seconds: Double = 0.0
  @Field val clips: List<ClipSpec> = emptyList()
  @Field val music: MusicSpec? = null
  /** The sound effects, already mixed into one file (EffectsLane). */
  @Field val lane: String? = null
  @Field val cards: List<CardSpec> = emptyList()
  /** The font files the words are drawn with, by name (missing: the phone's own bold font). */
  @Field val fonts: Map<String, String> = emptyMap()
  /** Where the MP4 goes (a file: address). */
  @Field val out: String = ""
}

class ClipSpec : Record {
  @Field val uri: String = ""
  @Field val photo: Boolean = false
  @Field val fromMs: Double = 0.0
  @Field val toMs: Double = 0.0
  @Field val speed: Double = 1.0
  @Field val volume: Double = 1.0
  /** Fills the frame (edges are cut) or fits in it (black bars). */
  @Field val fill: Boolean = true
  /** How its picture moves (Keys: seconds, zoom, x, y, turn, blur, light, split) and its colours. */
  @Field val keys: List<Double> = emptyList()
  @Field val look: List<Double> = emptyList()
}

class MusicSpec : Record {
  @Field val uri: String = ""
  @Field val fromMs: Double = 0.0
  @Field val toMs: Double = 0.0
  /** How loud it is over the video (Keys: seconds, volume). */
  @Field val keys: List<Double> = emptyList()
}

class SoundSpec : Record {
  @Field val uri: String = ""
  @Field val atMs: Double = 0.0
  @Field val volume: Double = 1.0
}

/** A moment of a clip (or a photo) to look at. */
class MomentSpec : Record {
  @Field val uri: String = ""
  @Field val photo: Boolean = false
  @Field val atMs: Double = 0.0
}

/** Words on the picture from `start` to `end` (seconds). */
class CardSpec : Record {
  @Field val start: Double = 0.0
  @Field val end: Double = 0.0
  @Field val text: String = ""
  @Field val y: Double = 0.5
  @Field val size: Double = 6.0
  @Field val color: String = "#ffffff"
  @Field val box: Boolean = false
  @Field val outline: Boolean = false
  @Field val hlFrom: Int = 0
  @Field val hlTo: Int = 0
  @Field val hlColor: String = "#ffffff"
  @Field val font: String = ""
  /** Only this many characters show yet. */
  @Field val chars: Int = 0
  /** How the words move (Keys: seconds after `zero`, alpha, scale, x, y, turn). */
  @Field val zero: Double = 0.0
  @Field val keys: List<Double> = emptyList()
}
