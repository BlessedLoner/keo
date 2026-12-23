package com.heykeo.video

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** The video to make, as src/lib/reel.ts (exportSpec) describes it. */
class ReelSpec : Record {
  @Field val width: Int = 1080
  @Field val height: Int = 1920
  @Field val clips: List<ClipSpec> = emptyList()
  @Field val music: MusicSpec? = null
  @Field val cards: List<CardSpec> = emptyList()
  /** The font file the words are drawn with (null: the phone's own bold font). */
  @Field val font: String? = null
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
}

class MusicSpec : Record {
  @Field val uri: String = ""
  @Field val fromMs: Double = 0.0
  @Field val volume: Double = 1.0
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
}
