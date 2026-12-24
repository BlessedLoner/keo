import { useEffect, useState } from 'react';
import { KEO_VOICES, keoVoice } from '@shared/voices';
import { Icon } from '../components/Icon';
import { Wave } from '../components/Wave';
import { errText, invoke } from '../lib/api';
import { voice } from '../lib/voice';
import { useApp } from '../state/AppState';

/** Choose Keo's voice: go through them, hear each one, start. Asked on the first call; changed from the call page. */
export function VoicePicker({ start, onDone, onClose }: { start: boolean; onDone: () => void; onClose: () => void }) {
  const app = useApp();
  const [at, setAt] = useState(() => KEO_VOICES.findIndex((v) => v.id === keoVoice(app.settings.data?.voice.keoVoice).id));
  const [again, setAgain] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const v = KEO_VOICES[at]!;
  const go = (i: number) => setAt((i + KEO_VOICES.length) % KEO_VOICES.length);

  // Heard as soon as it is shown; passing a voice quickly does not make it.
  useEffect(() => {
    let gone = false;
    setError(null);
    const t = window.setTimeout(() => {
      invoke('voice:sample', { voice: v.id })
        .then((clip) => (gone ? undefined : voice.playSample(clip)))
        .catch((e: unknown) => !gone && setError(errText(e)));
    }, 300);
    return () => {
      gone = true;
      window.clearTimeout(t);
      voice.stopSpeaking();
    };
  }, [v.id, again]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') setAt((i) => (i + 1) % KEO_VOICES.length);
      else if (e.key === 'ArrowLeft') setAt((i) => (i - 1 + KEO_VOICES.length) % KEO_VOICES.length);
      else if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const choose = async () => {
    setSaving(true);
    voice.stopSpeaking();
    try {
      await invoke('settings:update', { patch: { voice: { keoVoice: v.id, ttsEngine: 'keo' } } });
      onDone();
    } catch (e) {
      setError(errText(e));
      setSaving(false);
    }
  };

  return (
    <div className="cv-pick" role="dialog" aria-label="Choose Keo’s voice">
      <button className="cv-ghost cv-pick-x" aria-label="Close" onClick={onClose}>
        <Icon name="x" size={15} />
      </button>
      <h2>Choose Keo’s voice</h2>
      <button className="cv-pick-wave" aria-label={`Hear ${v.name} again`} onClick={() => setAgain((n) => n + 1)}>
        <Wave className="cv-wave" mood={app.voice.speaking ? 'speaking' : 'idle'} colors={v.colors} />
      </button>
      <div className="cv-pick-row">
        <button className="cv-ghost" aria-label="Previous voice" onClick={() => go(at - 1)}>
          <Icon name="chevronRight" size={16} className="cv-back" />
        </button>
        <div className="cv-pick-name" key={v.id} role="status">
          <strong>{v.name}</strong>
          <span>{v.line}</span>
        </div>
        <button className="cv-ghost" aria-label="Next voice" onClick={() => go(at + 1)}>
          <Icon name="chevronRight" size={16} />
        </button>
      </div>
      <div className="cv-pick-dots">
        {KEO_VOICES.map((x, i) => (
          <button key={x.id} className={i === at ? 'on' : ''} aria-label={x.name} aria-current={i === at} onClick={() => go(i)} />
        ))}
      </div>
      {error && <p className="cv-wrong">{error}</p>}
      <button className="cv-pick-go" disabled={saving} onClick={() => void choose()}>
        {start ? 'Start' : 'Use this voice'}
      </button>
    </div>
  );
}
