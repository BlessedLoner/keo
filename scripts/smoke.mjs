// Lifecycle smoke check for the built app.
// Launches the real Electron app twice against a DISPOSABLE profile directory
// with the deterministic test provider, and verifies:
//  - the renderer has no Node/Electron globals and only the narrow bridge
//  - unknown IPC channels and invalid inputs are rejected
//  - the renderer cannot make network requests
//  - a conversation round-trip works and persists across a restart
// No real provider, desktop input or Keo user profile is touched.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('electron');
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'keo-smoke-'));

function launch(run, extra = {}) {
  const out = path.join(profile, `smoke-${run}.json`);
  const env = { ...process.env, KEO_SMOKE: '1', KEO_ENABLE_TEST_PROVIDER: '1', KEO_USER_DATA_DIR: profile, KEO_SMOKE_OUT: out, ...extra };
  // A parent Electron-based tool may set this; it would make Electron run as plain Node.
  delete env.ELECTRON_RUN_AS_NODE;
  // A manual live send (KEO_LIVE_RESULTS_SEND) happens once, in the first run only.
  if (run !== 1) delete env.KEO_LIVE_RESULTS_SEND;
  // KEO_SMOKE_APP=<path to Keo.exe> runs the same checks against a packaged build.
  const app = process.env.KEO_SMOKE_APP;
  const r = spawnSync(app ?? electron, app ? [] : [root], {
    env,
    // Screenshot runs capture many windows and take longer; Studio's checks make real videos (about two minutes).
    // KEO_SMOKE_TIMEOUT_MS gives a slow PC more time (the checks are the same).
    timeout: Number(process.env.KEO_SMOKE_TIMEOUT_MS) || (process.env.KEO_LIVE_RESULTS_SEND ? 400_000 : process.env.KEO_SMOKE_SHOTS ? 360_000 : 240_000),
    encoding: 'utf8',
  });
  if (!fs.existsSync(out)) {
    console.error(r.stdout, r.stderr);
    throw new Error(`run ${run}: no smoke output (exit ${r.status})`);
  }
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok, detail });
};

const a = launch(1);
// KEO_SMOKE_ONLY=frames: parts of a real video made into clips (KEO_SMOKE_VIDEO, KEO_SMOKE_PARTS, KEO_SMOKE_EXPORT).
if (process.env.KEO_SMOKE_ONLY === 'frames') {
  const { looks = [], ...f } = a.frames ?? {};
  if (process.env.KEO_SMOKE_LOOK) looks.forEach((p, i) => fs.writeFileSync(path.join(process.env.KEO_SMOKE_LOOK, `frames-${String(i + 1).padStart(2, '0')}.png`), Buffer.from(p, 'base64')));
  const said = JSON.stringify(f, null, 1);
  check('frames: every part became a clip, and nothing went wrong in it', f.made?.length > 0 && f.made.every((m) => !m.error && !/could not/.test(m.note ?? '')), said);
  if (process.env.KEO_SMOKE_EXPORT) check('frames: every clip was exported', f.exported?.clips.every((c) => c.file && !c.error), said);
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}`);
  console.log(said);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}
// KEO_SMOKE_ONLY=film: scenes of a small film (same models and video as ears).
if (process.env.KEO_SMOKE_ONLY === 'film') {
  const { looks = [], ...f } = a.ears ?? {};
  if (process.env.KEO_SMOKE_LOOK) looks.forEach((p, i) => fs.writeFileSync(path.join(process.env.KEO_SMOKE_LOOK, `film-${i + 1}.png`), Buffer.from(p, 'base64')));
  const said = JSON.stringify(f, null, 1);
  check('film scenes: the page offers the kinds, and starts from the film style', /Funny\*/.test(f.page?.kinds ?? '') && f.page?.captions === 'Movie glow' && f.page?.headline === true && /Square/.test(f.page?.shape ?? '') && f.page?.wide <= 0, said);
  check('film scenes: a scene comes out with glowing captions in several colours', f.captions?.length > 4 && new Set(f.captions.map((c) => c.split(' ')[1])).size > 2, said);
  check('film scenes: slow motion and black and white land on the shot', !!f.slow && Math.abs(f.slow.in + 0.1 - f.bang) < 0.15 && f.mono > f.slow.start - 0.05 && f.mono < f.slow.start + 0.5, said);
  check('film scenes: it goes quiet before the shot, and the shot is loud, in the exported file', f.sound?.length === 24 && Math.max(...f.sound.slice(12, 17)) - Math.min(...f.sound.slice(8, 12)) > 12, said);
  check('film scenes: the exported file is as long as the edit', f.exported > 5 && Math.abs(f.exported - f.expected) < 0.2, said);
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}`);
  console.log(said);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}
// KEO_SMOKE_ONLY=ears: listening on this PC (KEO_SMOKE_SPEECH: the models' folder, KEO_SMOKE_VIDEO: a talking video).
if (process.env.KEO_SMOKE_ONLY === 'ears') {
  const { looks = [], ...e } = a.ears ?? {};
  if (process.env.KEO_SMOKE_LOOK) looks.forEach((p, i) => fs.writeFileSync(path.join(process.env.KEO_SMOKE_LOOK, `ears-${i + 1}.png`), Buffer.from(p, 'base64')));
  const said = e.error ?? JSON.stringify(e, null, 1);
  check('listening here: the page asks nothing technical, says how long it takes, and fits', /^Takes /.test(e.page?.takes ?? '') && e.page?.technical === null && e.page?.wide <= 0, said);
  const sound = (f) => f?.seconds > 5 && f.tone > 2000 && f.quiet < 200;
  check('listening here: the sound of WebM and MKV files is read in parts', sound(e.otherFiles.webm) && sound(e.otherFiles.mkv), said);
  check('listening here: the video plays in the page, also from far into it', e.plays?.length > 10 && e.plays?.played > 1, said);
  // KEO_SMOKE_BRIEF: the page and the files only (the listening itself takes many minutes).
  if (!process.env.KEO_SMOKE_BRIEF) {
  check('listening here: stopped on the way, what was heard is kept', e.stopped?.state === 'paused' && e.stopped?.heard > 0 && e.stopped?.heard < e.clip?.heard, said);
  check('listening here: a clip with exact words and captions comes out of it', e.clip?.state === 'ready' && e.clip?.exact === true && e.messages?.some((m) => /exact words of your clips/.test(m)) && e.clip?.words > 20 && e.clip?.captions > 5, said);
  check('listening here: captions for a normal video, exact, nothing sent', e.captions?.destination === 'this PC' && e.captions?.exact === true && e.captions?.words > 20, said);
  }
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}`);
  console.log(said);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}
// KEO_SMOKE_ONLY=sounds: just Keo's sound effects (about a minute).
if (process.env.KEO_SMOKE_ONLY === 'sounds') {
  const { look, ...s } = a.sounds ?? {};
  if (process.env.KEO_SMOKE_LOOK && look) fs.writeFileSync(path.join(process.env.KEO_SMOKE_LOOK, 'sounds-look.png'), Buffer.from(look, 'base64'));
  const said = s.error ?? JSON.stringify(s);
  const { look: addedLook, ...d } = s.added ?? {};
  delete s.added;
  if (process.env.KEO_SMOKE_LOOK && addedLook) fs.writeFileSync(path.join(process.env.KEO_SMOKE_LOOK, 'sounds-added.png'), Buffer.from(addedLook, 'base64'));
  const told = JSON.stringify(d);
  const has = (t) => d.cues?.some((c) => Math.abs(c[0] - t) < 0.01);
  check('add sound: the button puts sounds on the transitions and the title, shown landing one by one, and lists them', d.page?.steps > 1 && d.page?.list?.length === 3 && d.page?.wide <= 0 && has(1.2) && has(3) && has(6), told);
  const music = d.placed?.find((t) => t.track === 'Music by Keo')?.clips;
  check('add sound: Keo composes music as long as the video, in its own process, and the video is no longer', music?.length === 1 && music[0].seconds === 9 && music[0].in === 0 && d.composed?.length === 1 && / by Keo$/.test(d.composed[0].name) && d.composed[0].bytes === 44 + 9 * 48000 * 4 && d.both?.seconds < 9.1, told);
  check('add sound: the user’s own song can be chosen instead, from its strong part', d.own?.length === 1 && d.own[0].seconds === 9 && d.own[0].in > 8, told);
  check('add sound: the finished video has the effects at their moments and silence between them', d.effects?.title > 0.01 && d.effects?.spin > 0.01 && d.effects?.whip > 0.01 && d.effects?.silent < 0.002, told);
  check('add sound: the music plays throughout, fades out at the end and never distorts', d.both?.silent > 0.02 && d.both?.last < d.both?.end / 2 && d.both?.peak < 0.99, told);
  check('add sound: undo takes it all back', d.undone === true, told);
  check('sounds: an effect of every kind plays to its end in the window', s.kinds >= 15 && s.wrong?.length === 0, said);
  check('sounds: the Audio tab lists them all and finds one by what people call it', s.tab?.shown > 230 && s.tab?.name === 'Cash register', said);
  check('sounds: a sound dragged onto the timeline lands there', s.dropped?.length === 1 && s.dropped[0].start > 0 && Math.abs(s.dropped[0].seconds - 1.4) < 0.1, said);
  check('sounds: the finished video has them at their moments', Math.abs(s.heard?.firstAt - 1) < 0.06 && s.heard?.quiet < 0.001 && s.heard?.coin > 0.03, said);
  check('sounds: the finished video is in stereo (a whoosh goes from left to right)', s.heard?.channels === 2 && s.heard?.early[0] > s.heard?.early[1] * 1.5 && s.heard?.late[1] > s.heard?.late[0] * 1.5, said);
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok ? '' : ` — ${c.detail}`}`);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}
{
  const { look = [], ...c } = a.clips ?? {};
  // KEO_SMOKE_LOOK=<folder>: pictures of the finished scene, to look at.
  if (process.env.KEO_SMOKE_LOOK) look.forEach((p, i) => fs.writeFileSync(path.join(process.env.KEO_SMOKE_LOOK, `clip-look-${i + 1}.png`), Buffer.from(p, 'base64')));
  const said = c.error ?? JSON.stringify(c);
  check('clips: a 17-minute video opens, and its sound is read from the middle at the right moment', c.seconds > 1000 && Math.abs(c.toneAt - 2) <= 0.05 && Math.abs(c.soundSeconds - 5) < 0.05, said);
  check('clips: the picture is looked at for people and shot changes', c.samples === 16 && c.looked >= 8 && c.people === 0 && c.cuts?.length === 1 && Math.abs(c.cuts[0] - 1000) <= 0.07, said);
  check('clips: the clip is tall, captioned, as long as asked and has a cover', c.size === '1080x1920' && c.captions >= 2 && Math.abs(c.exported - c.expected) < 0.15 && c.cover === true, said);
  check('clips: the exported clip shows and sounds the right moment', c.colours?.[0].b > 120 && c.colours?.[1].r > 200 && c.colours?.[1].b < 60 && Math.abs(c.clipToneAt - 2) <= 0.07, said);
  check(`clips: ten minutes of sound are read quickly enough to look through a film (${((c.tenMinutesMs ?? 0) / 1000).toFixed(1)} s)`, c.tenMinutesMs > 0 && c.tenMinutesMs < 60_000, said);
  const act = c.action ?? {};
  check('clips: an action scene is found where the picture changes, opens on its strongest seconds, gets Keo’s sounds and exports whole', act.from <= 1000 && act.to > 1000 && act.opening >= 0.8 && act.kicks >= 2 && act.sounds?.length >= 2 && Math.abs(act.exported - act.expected) < 0.2, said);
}
// KEO_SMOKE_ONLY=clips: just clipping (minutes instead of the whole tour).
if (process.env.KEO_SMOKE_ONLY === 'clips') {
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok ? '' : ` — ${c.detail}`}`);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}
check('renderer has no require()', a.hasRequire === false, a.hasRequire);
check('renderer has no process', a.hasProcess === false, a.hasProcess);
check('renderer has no module', a.hasModule === false, a.hasModule);
check('bridge exposes only invoke/on/pathForFile', JSON.stringify(a.bridgeKeys) === '["invoke","on","pathForFile"]', a.bridgeKeys);
check('bridge is frozen', a.bridgeFrozen === true, a.bridgeFrozen);
check('unknown channel rejected', a.unknownChannel === 'rejected', a.unknownChannel);
check('invalid input rejected', a.invalidInput === 'invalid_input', a.invalidInput);
check('renderer network blocked', a.rendererNetwork === 'blocked', a.rendererNetwork);
check('UI rendered', a.rootRendered === true, a.rootRendered);
check('isolated profile in use', String(a.profile).includes('custom dir'), a.profile);
check('schema migrated', a.schemaVersion >= 1, a.schemaVersion);
check('OS secret encryption available', a.secretStorage === 'os-encrypted', a.secretStorage);
check('chat round-trip completes', a.assistantStatus === 'complete', `${a.assistantStatus}: ${a.assistantText}`);
check('capabilities registered', a.capabilities >= 15, a.capabilities);
check('trained wake word engine loads (Porcupine)', a.porcupineLoads === true, a.porcupineLoads);
if (process.env.KEO_SMOKE_DESKTOP === '1') {
  for (const st of a.selfTest?.steps ?? []) check(`desktop helper: ${st.title}`, st.ok, st.detail);
  check('desktop helper: self-test ran', Array.isArray(a.selfTest?.steps) && a.selfTest.steps.length === 7, a.selfTest?.error ?? a.selfTest?.advice);
}

const p = a.presence ?? {};
check('presence: no error', !p.error, p.error);
check('companion: exactly one window', p.companionSingle === true, p.companionSingle);
check('companion: never takes focus', p.companionFocusable === false, p.companionFocusable);
check('companion: always on top', p.companionAlwaysOnTop === true, p.companionAlwaysOnTop);
check('companion: placed on a display', p.companionOnScreen === true, p.companionOnScreen);
check('companion: rendered', p.companionRendered === true, p.companionRendered);
check('companion: may read presence', p.companionPresenceGet === 'ok', p.companionPresenceGet);
check('companion: cannot read memory', p.companionMemoryList === 'forbidden', p.companionMemoryList);
check('companion: cannot send chat', p.companionChatSend === 'forbidden', p.companionChatSend);
check('command bar: rendered', p.commandRendered === true, p.commandRendered);
check('command bar: may query chat', p.commandChatActive === 'ok', p.commandChatActive);
check('command bar: cannot change settings', p.commandSettingsUpdate === 'forbidden', p.commandSettingsUpdate);
check('command bar: cannot list desktop windows', p.commandDesktopList === 'forbidden', p.commandDesktopList);
check('shortcut: registers', p.shortcutRegistered === true, p.shortcutRegistered);
check('shortcut: released when disabled', p.shortcutReleasedWhenDisabled === true, p.shortcutReleasedWhenDisabled);
check('results window: shows the cards', p.resultsRendered === 2, p.resultsRendered);
check('results window: shows the title', typeof p.resultsTitle === 'string' && p.resultsTitle.startsWith('MacBook Pro M4'), p.resultsTitle);
check('results window: may read results', p.resultsGet === 'ok', p.resultsGet);
check('results window: cannot read memory', p.resultsMemoryList === 'forbidden', p.resultsMemoryList);
check('results window: cannot change settings', p.resultsSettingsUpdate === 'forbidden', p.resultsSettingsUpdate);
check('results window: cannot approve tasks', p.resultsTasksApprove === 'forbidden', p.resultsTasksApprove);
check('results window: steps aside during desktop work', p.resultsStepsAside === true, p.resultsStepsAside);
check('results window: stays closed once closed', p.resultsStaysClosed === true, p.resultsStaysClosed);
check('video window: rendered', p.videoRendered === true, p.videoRendered);
check('video window: does not take focus', p.videoFocused === false, p.videoFocused);
check('video window: may read the project', p.videoGet === 'ok', p.videoGet);
check('video window: cannot read memory', p.videoMemoryList === 'forbidden', p.videoMemoryList);
check('video window: cannot send chat', p.videoChatSend === 'forbidden', p.videoChatSend);
check('video window: cannot change settings', p.videoSettingsUpdate === 'forbidden', p.videoSettingsUpdate);
check('video window: cannot choose ffmpeg', p.videoPickFfmpeg === 'forbidden', p.videoPickFfmpeg);
check('video window: cannot start the ffmpeg download', p.videoSetupStart === 'forbidden', p.videoSetupStart);
check('video window: closes', p.videoClosed === true, p.videoClosed);
if (p.liveSend) console.log('LIVE send from the results window:', JSON.stringify(p.liveSend), 'window back:', p.liveResultsBack);
check('pencil: opens over the screen', p.pencilStarted === true && p.pencilRendered === true, p.pencilError ?? p.pencilStarted);
check('pencil: may read its screen picture', p.pencilContext === 'ok', p.pencilContext);
check('pencil: cannot send chat', p.pencilChatSend === 'forbidden', p.pencilChatSend);
check('pencil: draw, type and send reaches Keo', p.pencilSent === true, p.pencilSent);
check('pencil: closes', p.pencilClosed === true, p.pencilClosed);
check('marks: drawn over the screen', p.marksRendered === 2, p.marksError ?? p.marksRendered);
check('marks: click-through, never focused', p.marksClickThrough === true, p.marksClickThrough);
check('marks: cover only the marked area', p.marksPartial === true, p.marksPartial);
check('marks: cannot send chat', p.marksChatSend === 'forbidden', p.marksChatSend);
check('marks: gone again', p.marksClosed === true, p.marksClosed);
check('keo mode: shows Keo', p.keoModeRendered === true, p.keoModeError ?? p.keoModeRendered);
check('keo mode: may read presence', p.keoModePresence === 'ok', p.keoModePresence);
check('keo mode: cannot send chat', p.keoModeChatSend === 'forbidden', p.keoModeChatSend);
check('keo mode: closes', p.keoModeClosed === true, p.keoModeClosed);
check('WebP product pictures are converted to PNG', p.webpConverted === true, p.webpConverted);
check('copy from Keo’s window reaches the clipboard', p.copyText === true, p.copyText);
if (p.voiceSpeak) check('voice reply is spoken by the app voice', p.voiceSpeak.how === 'spoken', JSON.stringify(p.voiceSpeak));
check('report renders as PDF', p.reportPdf === true, p.reportError ?? p.reportPdf);
check('report renders as picture', p.reportPng === true, p.reportError ?? p.reportPng);
check('report renders again', p.reportAgain === true, p.reportError ?? p.reportAgain);
check('companion: closed when disabled', p.companionClosedWhenDisabled === true, p.companionClosedWhenDisabled);
check('presence: no orphan windows after shutdown', p.noPresenceWindowsAfterShutdown === true, p.noPresenceWindowsAfterShutdown);

const b = launch(2);
check('conversations persist across restart', b.conversationCount === (p.conversationsAfter ?? a.conversationCount) + 1, `${p.conversationsAfter ?? a.conversationCount} -> ${b.conversationCount}`);

// Keo Studio with real codecs: export, re-import, edit, export again, frames for Keo.
const st = a.studio ?? {};
check('studio: media loads in pages from another origin (development)', st.crossOrigin?.img === 640 && st.crossOrigin?.audio > 1.9 && st.crossOrigin?.bytes > 100000, st.error ?? JSON.stringify(st.crossOrigin));
check('studio: pictures and sound import', Array.isArray(st.imported) && st.imported.length === 2, st.error ?? JSON.stringify(st.imported));
check('studio: exports picture + animated text + sound to MP4', st.first?.frames === 60 && st.firstHasSound === true, st.error ?? JSON.stringify(st.first) + ' sound ' + st.firstHasSound);
check('studio: re-imports its own MP4 (video with sound)', typeof st.reimported === 'string' && st.reimported.startsWith('video:640x360:') && st.reimported.endsWith(':true'), st.error ?? st.reimported);
check('studio: edits and exports real H.264 again (exact decoding)', st.second?.frames >= 60 && st.second?.frames <= 61, st.error ?? JSON.stringify(st.second));
check('studio: the timeline sound is mixed for captions (speech found)', st.speech?.rate === 16000 && Math.abs(st.speech.seconds - 2) < 0.05 && st.speech.spans?.length === 1 && st.speech.spans[0].start < 0.1 && st.speech.spans[0].end > 1.9, st.error ?? JSON.stringify(st.speech));
check('studio: a video’s own sound is analysed for speech', Array.isArray(st.third?.speech) && st.third.speech.length >= 1 && st.third.speech[0].start < 0.2, st.error ?? JSON.stringify(st.third));
check('studio: voice clean-up, voice changer, loudness, colour, push-in, mirror, blend, volume keyframes and a sound effect export', st.third?.frames >= 55 && st.third?.frames <= 61 && st.third?.sound === true, st.error ?? JSON.stringify(st.third));
check('studio: motion design draws, moves and exports (presets, shapes, keyframes)', st.motion?.frames >= 70 && st.motion?.frames <= 73 && st.motion?.layers === 11 && Array.isArray(st.motion?.brightness) && st.motion.brightness.every((b) => b > 8) && new Set(st.motion.brightness).size > 1, st.error ?? JSON.stringify(st.motion));
check('studio: rich text draws in Keo’s own fonts (mixed fonts in one title)', st.richText?.differs === true && st.richText.bytes > 1000, st.error ?? JSON.stringify(st.richText));
check('studio: a video is split where its shot changes (decoded on this PC)', st.shots?.splits === 1 && Array.isArray(st.shots?.scenes) && Math.abs(st.shots.scenes[0] - 1.5) <= 0.07 && Math.abs(st.shots.starts[1] - 1.5) <= 0.07, st.error ?? JSON.stringify(st.shots));
check('studio: a clip plays backwards (reversed copy, picture and sound)', st.reverse?.sound === true && Math.abs(st.reverse?.duration - 3) < 0.1 && st.reverse.first.r > 200 && st.reverse.first.b < 60 && st.reverse.first.g < 60 && st.reverse.last.g > 80, st.error ?? JSON.stringify(st.reverse));
check('studio: an adjustment layer changes what is under it, only while it is on', st.adjust?.during <= 6 && st.adjust?.after >= 40, st.error ?? JSON.stringify(st.adjust));
check('studio: exports an animated GIF and the sound alone (WAV)', st.formats?.gif.head === 'GIF89a' && st.formats.gif.frames === 30 && st.formats.gif.width === 480 && st.formats.gif.ends === 59 && st.formats.wav.head === 'WAVE' && Math.abs(st.formats.wav.seconds - 2) < 0.1 && st.formats.wav.peak > 1000, st.error ?? JSON.stringify(st.formats));
check('studio: background noise is taken out of a real recording, the voice stays', st.denoise?.pauseDb > 10 && Math.abs(st.denoise?.voiceDb) < 2, st.error ?? JSON.stringify(st.denoise));
check('studio: text curves along an arc', st.curve?.straight > 5 && st.curve?.curved > st.curve.straight * 2, st.error ?? JSON.stringify(st.curve));
// The copy is made at 30 fps on strong PCs (8+ threads) and 25 fps on others (smoother playback there).
check('studio: a light preview copy plays in the preview, the export keeps the original', st.previewCopy?.made === 1 && st.previewCopy.isCopy && st.previewCopy.original && st.previewCopy.frames >= (os.cpus().length >= 8 ? 30 : 25) * 3 * 0.92 && st.previewCopy.sound, st.error ?? JSON.stringify(st.previewCopy));
check('studio: a title follows a moving thing in a real video (motion tracking)', st.track?.points >= 25 && Math.abs(st.track.firstX - 0.2) < 0.02 && Math.abs(st.track.lastX - 0.8) < 0.06 && Math.abs(st.track.lastY - 0.3) < 0.04, st.error ?? JSON.stringify(st.track));
check('studio: a shaky video is steadied (the clip moves against the shake)', st.steady?.zoom > 1 && st.steady.against >= st.steady.steps * 0.6, st.error ?? JSON.stringify(st.steady));
check('studio: AI background removal runs on this PC (no people: the picture is removed)', typeof st.cutout?.after === 'object' && st.cutout.after.r > 200 && st.cutout.after.g < 50 && st.cutout.after.b < 50 && !(st.cutout.before.r > 200 && st.cutout.before.g < 50), st.error ?? JSON.stringify(st.cutout));
check('studio: a phone video stored lying down plays upright (size and frames)', st.turned?.size === '180x320' && st.turned.rotation === 90 && st.turned.top.r > 200 && st.turned.top.b < 60 && st.turned.bottom.b > 200 && st.turned.bottom.r < 60, st.error ?? JSON.stringify(st.turned));
check('studio: the sound library: music added once, found by genre, put under the video ducked and faded', st.sounds?.found?.includes('drums') && Math.abs(st.sounds.seconds - 8) < 0.1 && st.sounds.music?.track === 'Music' && st.sounds.music.duration === 6 && st.sounds.music.duck === -14 && st.sounds.music.fadeOut === 1.5 && st.sounds.effects[0] === 1, st.error ?? JSON.stringify(st.sounds));
check('studio: a template is learned from its real frames and its edit made again with the user’s clips', st.template?.kinds === 'cscse' && st.template.cuts.every((c, i) => Math.abs(c - [1.5, 3, 4.5, 6][i]) < 0.1) && st.template.endCard.on && st.template.cutaways === 1 && st.template.broll[0]?.[2] === true && Math.abs(st.template.broll[0][0] - 1.5) < 0.1 && st.template.endText && st.template.whooshes.length === 1, st.error ?? JSON.stringify(st.template));
check('studio: a faceless video is made from a script (voice, pictures, captions) and exported', st.faceless?.scenes === 3 && st.faceless?.voice === 3 && st.faceless?.captions >= 3 && st.faceless?.sound === true && st.faceless?.frames > 60, st.error ?? JSON.stringify(st.faceless));
check('studio: export choices (720p, 24 fps, a file name)', st.exportChoices?.width === 720 && st.exportChoices?.height === 720 && st.exportChoices?.named === 'Smoke faceless 720.mp4' && Math.abs(st.exportChoices.frames - st.exportChoices.seconds * 24) <= 1, st.error ?? JSON.stringify(st.exportChoices));
check('studio: an export can be stopped', st.stopped?.asked === true && st.stopped?.result !== 'finished', st.error ?? JSON.stringify(st.stopped));
const bd = a.build ?? {};
check('builder: a page loads its libraries (GSAP, three.js by its npm path) from its own folder', bd.first?.gsap === 'object' && bd.first?.three === 'function', bd.error ?? JSON.stringify(bd));
check('builder: the API runs in the sandbox and its database keeps the data', bd.first?.created === 1 && bd.first?.orders === 1 && bd.again?.orders === 2 && bd.dbSaved === true, bd.error ?? JSON.stringify(bd));
check('builder: a built page cannot reach the internet', bd.first?.network === 'blocked', bd.error ?? JSON.stringify(bd.first));
check('builder: Keo sees the page (screenshot; the blocked internet call said plainly, no other errors)', bd.screenshot === true && (bd.errors ?? []).length >= 1 && bd.errors.every((e) => e.startsWith('Blocked: the page tried to reach https://example.com')), bd.error ?? JSON.stringify(bd.errors));
check('studio: cut to the beat finds the beat in real decoded sound', st.beat?.placed === 3 && st.beat.lengths.every((l) => l > 0.85 && l < 1.15), st.error ?? JSON.stringify(st.beat));
check('studio: read aloud puts a voice under the text', st.readAloud?.seconds > 0.5 && st.readAloud?.start === 0.5, st.error ?? JSON.stringify(st.readAloud));
check('studio: a speed curve exports at its new length', st.speedCurve?.frames > 10 && Math.abs(st.speedCurve.seconds - st.speedCurve.expected) < 0.1, st.error ?? JSON.stringify(st.speedCurve));
check('studio: green screen is keyed away on the graphics card', st.chroma?.before?.g > 200 && st.chroma?.before?.r < 60 && st.chroma?.after?.r > 200 && st.chroma?.after?.g < 60, st.error ?? JSON.stringify(st.chroma));
check('studio: frames for Keo to look at are drawn', Array.isArray(st.frames) && st.frames.length === 2 && st.frames.every((f) => f.width === 180 && f.centre > 20), st.error ?? JSON.stringify(st.frames));

// Switching to another data folder happens in place: same window, same process, other data.
const s = launch(3, { KEO_SMOKE_SWITCH: '1' });
check('switching accounts: no restart, same window', s.sameWindow === true && !s.error, s.error ?? s.sameWindow);
check('switching accounts: the other folder’s chats stay behind', Array.isArray(s.titles) && !s.titles.includes('before the switch'), JSON.stringify(s.titles));
check('switching accounts: Keo answers on the new folder', s.mode === 'local' && s.ownKeys === true, `${s.mode} ${s.ownKeys}`);

const logDir = path.join(profile, 'logs');
const logs = fs.readdirSync(logDir).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('\n');
check('log has startup + shutdown events', logs.includes('"app.ready"') && logs.includes('"app.shutdown"'), '');
check('log contains no message text', !logs.includes('hello from smoke test'), '');

let failed = 0;
for (const c of checks) {
  if (!c.ok) failed++;
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `  (got: ${JSON.stringify(c.detail)})`}`);
}
console.log(`\n${checks.length - failed}/${checks.length} smoke checks passed. Disposable profile: ${profile}`);
fs.rmSync(profile, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
