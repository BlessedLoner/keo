import { useEffect, useState } from 'react';
import { keoVoice } from '@shared/voices';
import { Icon } from '../components/Icon';
import { Wave } from '../components/Wave';
import { invoke } from '../lib/api';
import { emblemFor, listenRelayedLevel, relayedLevel, usePresence } from '../lib/presence';
import type { WaveMood } from './voiceWave';

/** Keo mode: the call in full screen. The wave moves with the real sound, sent over by the main window. */
export function KeoModeApp() {
  const p = usePresence();
  const state = emblemFor(p);
  const vm = p?.voiceMode;
  const [voice, setVoice] = useState(() => keoVoice(null));
  const mood: WaveMood = vm?.active
    ? vm.state === 'speaking' || vm.state === 'confirming'
      ? 'speaking'
      : vm.state === 'listening'
        ? vm.muted
          ? 'muted'
          : 'listening'
        : 'thinking'
    : state === 'listening' || state === 'speaking'
      ? state
      : state === 'idle'
        ? 'idle'
        : 'thinking';

  useEffect(() => {
    document.documentElement.classList.add('keomode-root');
    listenRelayedLevel();
    void invoke('settings:get', {})
      .then((s) => setVoice(keoVoice(s.voice.keoVoice)))
      .catch(() => undefined);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void invoke('keomode:close', {});
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="keomode">
      <Wave className="km-sphere" mood={mood} colors={voice.colors} level={relayedLevel} />
      <header className="km-top">
        <span />
        <button className="km-x" aria-label="Close full screen" title="Close (Esc)" onClick={() => void invoke('keomode:close', {})}>
          <Icon name="x" size={16} />
        </button>
      </header>
      <footer className="km-bottom">
        <button className={`cv-call ${vm?.active ? 'end' : 'start'}`} aria-label={vm?.active ? 'End the call' : 'Start a call'} title={vm?.active ? 'End the call' : 'Start a call'} onClick={() => void invoke(vm?.active ? 'voice:modeStop' : 'voice:modeStart', {})}>
          <Icon name="phone" size={24} />
        </button>
      </footer>
    </div>
  );
}
