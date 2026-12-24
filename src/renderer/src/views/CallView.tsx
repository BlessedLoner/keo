import { useEffect, useState } from 'react';
import { keoVoice, voiceChosen } from '@shared/voices';
import { useAccount } from '../components/AccountPanel';
import { Icon } from '../components/Icon';
import { useUi } from '../components/ui';
import { Wave } from '../components/Wave';
import { errText, invoke } from '../lib/api';
import type { WaveMood } from '../presence/voiceWave';
import { useApp } from '../state/AppState';
import { VoicePicker } from './VoicePicker';

/**
 * A call with Keo: the wave, how long it has lasted, and the buttons. The wave moves with the real
 * sound (this window records and speaks); words appear only when something is wrong.
 */
export function CallView() {
  const app = useApp();
  const ui = useUi();
  const account = useAccount();
  const vm = app.presence?.voiceMode;
  const inCall = !!vm?.active;
  const realtime = inCall && !!vm.realtime;
  const muted = inCall && !!vm.muted;
  const mood: WaveMood = !inCall ? 'idle' : vm.state === 'speaking' || vm.state === 'confirming' ? 'speaking' : vm.state === 'listening' ? (muted ? 'muted' : 'listening') : 'thinking';
  const settings = app.settings.data?.voice;
  const keoSpeaks = !!account?.signedIn && settings?.ttsEngine === 'keo';
  const voice = keoVoice(settings?.keoVoice);
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<'first' | 'change' | null>(null);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');

  // The call's clock.
  useEffect(() => {
    if (inCall) setSince((s) => s ?? Date.now());
    else setSince(null);
  }, [inCall]);
  useEffect(() => {
    if (!since) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [since]);

  const call = async (on: boolean) => {
    setBusy(true);
    try {
      await invoke(on ? 'voice:modeStart' : 'voice:modeStop', {});
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  // The first call asks which voice Keo should have (its own voices come with the Keo account).
  const press = () => {
    if (!inCall && account?.signedIn && !voiceChosen(settings?.keoVoice)) setPicking('first');
    else void call(!inCall);
  };
  const sendTyped = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    await invoke('call:type', { text }).catch((e: unknown) => ui.error(errText(e)));
  };
  const mute = () => void invoke('call:mute', { muted: !muted }).catch((e: unknown) => ui.error(errText(e)));

  const secs = since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
  const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

  if (picking && !inCall)
    return (
      <div className="callview">
        <VoicePicker
          start={picking === 'first'}
          onClose={() => setPicking(null)}
          onDone={() => {
            const first = picking === 'first';
            setPicking(null);
            if (first) void call(true);
          }}
        />
      </div>
    );
  return (
    <div className={`callview ${inCall ? 'on' : 'off'}`}>
      <Wave className="cv-wave" mood={mood} colors={voice.colors} />
      <header className="cv-top">
        <span className="cv-clock">{inCall ? clock : ''}</span>
        <button className="cv-ghost" title="Full screen" aria-label="Full screen" onClick={() => void invoke('call:fullscreen', {})}>
          <Icon name="expand" size={15} />
        </button>
      </header>
      <footer className="cv-bottom">
        {inCall && app.voice.error && (
          <p className="cv-wrong" role="status">
            {app.voice.error}
          </p>
        )}
        {realtime && typing && (
          <form
            className="cv-type"
            onSubmit={(e) => {
              e.preventDefault();
              void sendTyped();
            }}
          >
            <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Type instead of talking" aria-label="Type a message to Keo" maxLength={2000} />
            <button type="submit" className="cv-send" aria-label="Send" disabled={!draft.trim()}>
              <Icon name="send" size={15} />
            </button>
          </form>
        )}
        {!inCall && account?.signedIn && (
          <button className="cv-voice" onClick={() => setPicking('change')} aria-label={keoSpeaks ? `Keo’s voice: ${voice.name}. Change it.` : 'Choose Keo’s voice'}>
            {keoSpeaks ? voice.name : 'Choose a voice'}
            <Icon name="chevronRight" size={13} />
          </button>
        )}
        <div className="cv-dock">
          {inCall && (
            <button className={`cv-round ${muted ? 'on' : ''}`} onClick={mute} disabled={!realtime} aria-pressed={muted} aria-label={muted ? 'Unmute' : 'Mute'} title={realtime ? (muted ? 'Unmute' : 'Mute') : 'Mute works when you are signed in to Keo Cloud'}>
              <Icon name={muted ? 'mute' : 'mic'} size={20} />
            </button>
          )}
          <button className={`cv-call ${inCall ? 'end' : 'start'}`} disabled={busy} onClick={press} aria-label={inCall ? 'End the call' : 'Start a call'} title={inCall ? 'End the call (or say “hang up”)' : 'Start a call (or say “call Keo”)'}>
            <Icon name="phone" size={24} />
          </button>
          {inCall && (
            <button className={`cv-round ${typing ? 'on' : ''}`} onClick={() => setTyping((t) => !t)} disabled={!realtime} aria-pressed={typing} aria-label="Type instead" title={realtime ? 'Type instead of talking' : 'Typing works when you are signed in to Keo Cloud'}>
              <Icon name="text" size={20} />
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
