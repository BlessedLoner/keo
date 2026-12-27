/**
 * What a spoken answer means, when Keo asked "Shall I?" — and whether the user is ending a call.
 * An answer counts only when the whole of it says so: "I'm not sure", "is that correct?" and "yes, but
 * change the title" are not a yes; "stop the music" and "cancel my 3 o'clock meeting" do not end a call.
 */
const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const SMALL = "please|keo|thanks|thank you|now|then|oh|um+|uh+|well|so|for me|right now|you can|you may|just";
const YES_UNIT = "yes|yeah|yep|yup|yea|ya|sure( thing)?|ok(ay)?|alright|all right|of course|absolutely|definitely|certainly|go ahead|go for it|go on|do it|do that|do so|please do|i confirm|confirm(ed)?|i approve|approved?|correct|that's (right|correct|fine|good|ok(ay)?)|sounds good|perfect|exactly|(send|post|delete|submit|pay|buy|click|press|open|install|share|publish)( (it|that|them|this))?";
const NO_UNIT = "no|nope|nah|no way|no thanks?|no thank you|don't|do not|don't (do|send|post|delete|submit|pay|click|press|open)( (it|that|them|this))?|do not (do|send|post|delete|submit|pay|click|press|open)( (it|that|them|this))?|cancel( (it|that))?|never ?mind|not now|not yet|leave it|forget it|stop|wait|hold on|deny|denied|skip it";
const only = (unit: string) => new RegExp(`^((${SMALL}) )*(${unit})( (${unit}|${SMALL}))*$`);
const YES = only(YES_UNIT);
const NO = only(NO_UNIT);
/** A clear yes with a few words after it ("yes, send it to Ada") — unless those words change something. */
const YES_FIRST = /^(yes|yeah|yep|yup|go ahead)\b/;
const NO_FIRST = /^((oh|um+|uh+|well|please|actually|ok(ay)?) )*(no|nope|nah|don't|do not|cancel|stop|never ?mind|not now|not yet)\b/;
const CHANGES = /\b(no|not|don't|but|if|unless|until|after|before|instead|first|change|actually|wait|except|only|rather|when|what|why|how|who|which|maybe|think|and|then|also)\b/;

export function answerOf(said: string): 'yes' | 'no' | null {
  const t = plain(said);
  if (!t || /\?\s*$/.test(said.trim())) return null;
  if (/^(no problem|not a problem|why not)\b/.test(t)) return 'yes';
  if (NO.test(t)) return 'no';
  if (YES.test(t)) return 'yes';
  if (NO_FIRST.test(t)) return 'no';
  if (YES_FIRST.test(t) && t.split(' ').length <= 9 && !CHANGES.test(t)) return 'yes';
  return null;
}

/** An answer with nothing else in it ("yes", "no don't"): the rest of a longer one is a new instruction. */
export function bareAnswer(said: string): 'yes' | 'no' | null {
  const t = plain(said);
  if (!t || /\?\s*$/.test(said.trim())) return null;
  return NO.test(t) ? 'no' : YES.test(t) ? 'yes' : null;
}

const BYE_UNIT = "stop|stop (it|now|listening|talking|the call|this call|voice mode)|that's all|that is all|that'll be all|that will be all|that's it|goodbye|good bye|bye|good ?night|hang up|end (the |this )?call|end it|thanks? keo|thank you keo|never ?mind|cancel|cancel (it|that)|go to sleep|we're done|we are done|i'm done|i am done";
const BYE_SMALL = `${SMALL}|ok(ay)?|alright|all right|for (now|today)|and|very much|so much|a lot|talk (to you )?(soon|later|tomorrow)|see you( (soon|later|tomorrow))?|have a (good|nice|great) (day|night|evening|one)`;
const BYE = new RegExp(`^((${BYE_SMALL}) )*(${BYE_UNIT})( (${BYE_UNIT}|${BYE_SMALL}))*$`);

/** The user is ending the call, and saying nothing else. */
export function isGoodbye(said: string): boolean {
  return BYE.test(plain(said)) && !/\?\s*$/.test(said.trim());
}
