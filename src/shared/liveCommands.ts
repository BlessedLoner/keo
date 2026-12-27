/**
 * Live mode's ears: a spoken sentence turned straight into one step, with no AI model in between —
 * "open Chrome", "click the red button", "type hello world in the box under the green section",
 * "press enter", "scroll down", "go back", "save". Anything it does not recognise goes to Keo's full
 * agent instead (null).
 */
export type LiveCommand =
  | { kind: 'open'; app: string }
  | { kind: 'click'; target: string; how: 'click' | 'double_click' | 'right_click' }
  | { kind: 'type'; text: string; target: string | null; add?: boolean }
  | { kind: 'keys'; combo: string; say: string }
  | { kind: 'scroll'; direction: 'up' | 'down'; amount: number }
  /** Search inside the app in front ("search for GTA" in the Store, Edge, YouTube…). */
  | { kind: 'search'; query: string }
  | { kind: 'control'; what: 'stop_live' | 'stop' | 'pause' | 'resume' | 'yes' | 'no' | 'undo_last' };

/** Words that are a key or a shortcut rather than something on the screen ("press enter", "save"). */
const KEYS: Array<[RegExp, string, string]> = [
  [/^(press |hit )?(the )?enter( key)?$/, 'enter', 'Enter'],
  [/^(press |hit )?(the )?(escape|esc)( key)?$/, 'escape', 'Escape'],
  [/^(press |hit )?(the )?tab( key)?$/, 'tab', 'Tab'],
  [/^(press |hit )?(the )?(backspace|delete that|delete the last (word|letter))$/, 'backspace', 'Backspace'],
  [/^(press |hit )?(the )?space( ?bar)?$/, 'space', 'Space'],
  [/^(go )?back$|^go to the previous page$/, 'alt+left', 'Back'],
  [/^(go )?forward$/, 'alt+right', 'Forward'],
  [/^(refresh|reload)( the page| it)?$/, 'f5', 'Refresh'],
  [/^save( it| this| the file| that)?$/, 'ctrl+s', 'Save'],
  [/^select all$/, 'ctrl+a', 'Select all'],
  [/^copy( it| that| this)?$/, 'ctrl+c', 'Copy'],
  [/^paste( it| that| here)?$/, 'ctrl+v', 'Paste'],
  [/^cut( it| that| this)?$/, 'ctrl+x', 'Cut'],
  [/^undo( that| it)?$/, 'ctrl+z', 'Undo'],
  [/^redo( that| it)?$/, 'ctrl+y', 'Redo'],
  [/^(new tab|open a new tab)$/, 'ctrl+t', 'New tab'],
  [/^(close (the |this )?tab)$/, 'ctrl+w', 'Close tab'],
  [/^(zoom in)$/, 'ctrl+=', 'Zoom in'],
  [/^(zoom out)$/, 'ctrl+-', 'Zoom out'],
  [/^(find|search) on (the |this )?page$/, 'ctrl+f', 'Find'],
];

const clean = (s: string) =>
  s
    .trim()
    .replace(/^(ok(ay)?|alright|now|then|and|so|please|keo)[,\s]+/gi, '')
    .replace(/[,\s]+(please|thanks|thank you)$/i, '')
    .replace(/[.!?]+$/, '')
    // Speech-to-text marks a pause after the command word with a full stop: "Type. Hello world".
    .replace(/^(type|write|open|click|double[- ]click|right[- ]click|press|scroll|add|put|enter)[.,]\s+/i, '$1 ')
    .trim();

const STOPS = /^(stop|stop stop( stop)?|no stop|stop (it|that|now|there|everything|moving|driving|accelerating|braking|steering|turning|running|walking|shooting|firing|jumping|scrolling|typing|writing|clicking|what you'?re doing|(the |this |my )?(car|truck|bike|bus|van|vehicle|plane|horse|player|character))( now)?|freeze|enough|that'?s enough)$/;

/** "Start the race", "run faster", "run to the door": said to a game or a page, not the name of an app. */
const NOT_AN_APP = /^(it|again|over|now|this|that|a|an|my|your|faster|slower|fast|quickly|forward|forwards|back|backwards|left|right|away|ahead|straight|to|towards?|from|for|with|in|into|on|at|through|around|up|down|(new )?(game|race|match|round|level|mission|lap|engine|car|recording|timer|stopwatch|driving|playing|running|walking|moving|shooting|typing|writing))( |$)/;

/** One spoken sentence as a step, or null when it needs Keo's full agent. */
export function parseLive(spoken: string): LiveCommand | null {
  let s = clean(spoken);
  for (let i = 0; i < 3; i++) s = clean(s);
  const t = s.toLowerCase();
  if (!t) return null;

  if (/^(stop|end|exit|leave|turn off|close) (the )?live( mode)?$|^(stop|that'?s all|we'?re done) listening$/.test(t)) return { kind: 'control', what: 'stop_live' };
  // "Stop" ends what Keo is doing; "wait" only holds it, for "carry on".
  if (STOPS.test(t)) return { kind: 'control', what: 'stop' };
  if (/^(wait|hold on|pause|hang on|(just )?(wait )?(a|one) (second|moment|minute)|wait wait)$/.test(t)) return { kind: 'control', what: 'pause' };
  if (/^(continue|carry on|go on|keep going|resume)$/.test(t)) return { kind: 'control', what: 'resume' };
  if (/^(yes|yeah|yep|yes please|do it|go ahead|confirm|send it|yes,? (send|post|delete|submit|pay)( it)?)$/.test(t)) return { kind: 'control', what: 'yes' };
  if (/^(no|nope|don'?t|cancel( that)?|never ?mind)$/.test(t)) return { kind: 'control', what: 'no' };

  for (const [re, combo, say] of KEYS) if (re.test(t)) return { kind: 'keys', combo, say };
  const press = /^(press|hit|use) (the )?((ctrl|control|alt|shift|win|windows)( ?\+ ?| plus | )[a-z0-9]+|f\d{1,2}|enter|escape|tab|delete|home|end|page up|page down|up|down|left|right)( key)?$/.exec(t);
  if (press) return { kind: 'keys', combo: press[3]!.replace(/control/, 'ctrl').replace(/windows/, 'win').replace(/ ?plus ?| ?\+ ?/g, '+').replace(/ (?=[a-z0-9]+$)/, '+').replace(/ /g, ''), say: press[3]! };

  const scroll = /^scroll (up|down)( (a (little|bit)|a lot|more|to the (top|bottom)))?$/.exec(t);
  if (scroll) return { kind: 'scroll', direction: scroll[1] as 'up' | 'down', amount: /a lot|top|bottom/.test(scroll[2] ?? '') ? 15 : /little|bit/.test(scroll[2] ?? '') ? 3 : 6 };

  // "search for GTA", "look up cheap flights", "search GTA" — in the app in front (never "search on the page": that is Find, above).
  // A task ("search for flights and book the cheapest") is for Keo's agent, not a single search.
  const search = /^(search|look up|google)( for| up)? (.+)$/i.exec(s);
  if (search && !/^(the |this |a )?(file|folder|files)\b/i.test(search[3]!) && search[3]!.split(/\s+/).length <= 8 && !/\b(and|then)\b/i.test(search[3]!)) return { kind: 'search', query: search[3]!.replace(/^["“']|["”']$/g, '').trim() };

  const open = /^(open|launch|start|run)( up)? (the )?(.+?)( app)?$/.exec(t);
  const loose = open && /^(start|run)$/.test(open[1]!) && (!!open[3] || NOT_AN_APP.test(open[4]!));
  if (open && !loose && !/\b(the|a) (file|folder|link|tab)\b/.test(open[4]!) && open[4]!.split(' ').length <= 4) return { kind: 'open', app: s.slice(s.toLowerCase().indexOf(open[4]!), s.toLowerCase().indexOf(open[4]!) + open[4]!.length) };

  // "type hello world in the box under the green section", "write my name in the second paragraph"
  const typeIn = /^(type|write|enter|put|add|append)( in)? (.+?) (in|into|inside|on|to) (the )?(.+)$/i.exec(s);
  if (typeIn && /\b(box|field|bar|input|paragraph|section|line|area|search|form|space)\b/i.test(typeIn[6]!)) return { kind: 'type', text: typeIn[3]!.replace(/^["“']|["”']$/g, ''), target: `the ${typeIn[6]}`, ...(/^(add|append)$/i.test(typeIn[1]!) ? { add: true } : {}) };
  const typeOnly = /^(type|write)( out)? (.+)$/i.exec(s);
  if (typeOnly) return { kind: 'type', text: typeOnly[3]!.replace(/^["“']|["”']$/g, ''), target: null };

  const click = /^(double[- ]click|right[- ]click|click|tap|press|select|hit|choose|pick)( on)? (.+)$/.exec(t);
  if (click) {
    const how = click[1]!.startsWith('double') ? 'double_click' : click[1]!.startsWith('right') ? 'right_click' : 'click';
    const at = t.indexOf(click[3]!);
    return { kind: 'click', target: s.slice(at, at + click[3]!.length), how };
  }
  return null;
}

/** A plain-words name for a button's effect, from its name, for the approval question. */
export function effectOf(name: string): 'sends' | 'posts' | 'pays' | 'deletes' | 'submits' | 'installs' | null {
  const n = name.toLowerCase();
  if (/\b(send|reply|forward)\b/.test(n)) return 'sends';
  if (/\b(post|publish|tweet|share now)\b/.test(n)) return 'posts';
  if (/\b(pay|buy|purchase|order|checkout|check out|transfer|withdraw)\b/.test(n)) return 'pays';
  if (/\b(delete|remove|erase|discard|empty|uninstall|close account|deactivate)\b/.test(n)) return 'deletes';
  if (/\b(submit|apply|sign up|register|confirm)\b/.test(n)) return 'submits';
  if (/\b(install|update now)\b/.test(n)) return 'installs';
  return null;
}

/**
 * "Write a cover letter for the designer job" asks Keo to write one, not to type those words: the
 * brain writes it (typed as it is made). "Write hello world" still types the words.
 */
export function composes(c: LiveCommand | null): boolean {
  return c?.kind === 'type' && !c.target && /^(me |us |him |her |them )?(a|an|some|my|the|our|another|one|two|three|\d+)\s+(\w+\s+){0,3}(cover letter|letter|e-?mails?|essays?|story|stories|poems?|paragraphs?|summary|reply|response|message|post|tweet|caption|note|article|report|intro(duction)?|bio|description|proposal|speech|script|outline|list|cv|resume|résumé|review|blog|thank you|apology)\b/i.test(c.text);
}

/** A long sentence split into its instructions: "open the Store, search for GTA, then scroll down". */
export function splitInstructions(said: string): string[] {
  return said.split(/\s*(?:,?\s*\b(?:and then|then|after that|and)\b\s+|[.;,]\s+)(?=(?:open|launch|start|click|double|right|type|write|press|scroll|go|save|copy|paste|select|undo|tap|search|look up|google|close|switch to|play|zoom)\b)/i).filter((p) => p.trim());
}

/**
 * What the user said on a phone call, when it is plainly for their PC and Keo's instant steps know it:
 * those words, to send straight there with no AI in between. Null: Keo's AI decides (it may still ask
 * the PC). `onPc`: they were just telling the PC what to do, so "scroll down" is meant for it too.
 */
export function straightToPc(said: string, onPc: boolean): string | null {
  const PC = /[,\s]*\b(?:on|in|at) (?:my|the) (?:pc|computer|laptop|desktop)\b/i;
  const named = PC.test(said);
  const text = said.replace(PC, '').replace(/^\W*(?:(?:hey |ok(?:ay)? )?keo[,\s]+)?(?:(?:can|could|would) you |please )*/i, '').replace(/\s+/g, ' ').trim();
  const steps = splitInstructions(text).map((p) => ({ p: p.trim(), c: parseLive(p) }));
  if (!steps.length || steps.some(({ c }) => !c || c.kind === 'control' || composes(c))) return null;
  if (named) return text;
  // "Pick one for me" is talk, not a click.
  if (onPc) return steps.some(({ p, c }) => c!.kind === 'click' && !/^(double|right|click|tap|press)/i.test(p)) ? null : text;
  // Out of the blue only "open <app>": Keo cannot open anything on the phone, so it means the PC.
  return steps[0]!.c!.kind === 'open' && /^(open|launch)\b(?! (?:up|an?|my|your)\b)/i.test(steps[0]!.p) ? text : null;
}
