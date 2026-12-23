import { useState } from 'react';
import { studioPrice } from '@shared/aiPrices';
import { nearestSeconds, SHOT_MODEL_IDS, usdPerSecond, type ShotModelId } from '@shared/videoModels';
import type { Asset, MediaClip } from '@shared/studio';
import { Icon } from '../components/Icon';
import { useUi } from '../components/ui';
import { errText, invoke } from '../lib/api';
import { Section } from './fields';
import { useStudioAi } from './StudioCredits';

/** About what a shot costs (silent where the model allows), as in the main process: from the one list of models. */
type Model = ShotModelId;
const nearest = (m: Model, s: number) => nearestSeconds(m, s);
const cost = (m: Model, s: number) => Math.ceil(nearest(m, s) * usdPerSecond(m, false) * 100 - 1e-6) / 100;

/**
 * Redo or extend one shot (Video tab of a selected video clip): a new take of an AI shot in the
 * same place, or the shot made longer from its last frame. The price is shown before anything
 * is paid.
 */
export function ShotAgain({ projectId, clip, asset }: { projectId: string; clip: MediaClip; asset: Asset }) {
  const ui = useUi();
  const ai = useStudioAi();
  const via = ai.status?.via ?? null;
  const ready = !ai.status || via !== null;
  const recipe = asset.aiRecipe;
  const model: Model = recipe && (SHOT_MODEL_IDS as string[]).includes(recipe.model) ? (recipe.model as Model) : 'kling-3-pro';
  const [prompt, setPrompt] = useState('');
  const [seconds, setSeconds] = useState(5);
  const [busy, setBusy] = useState<'redo' | 'extend' | 'finish' | null>(null);
  // A Kling 4.5 draft (480p) can become the full 1080p shot: the same clip and motion.
  const draft = !!recipe?.draft;
  const most = model === 'kling-4.5' ? 45 : 15;

  const go = async (mode: 'redo' | 'extend' | 'finish') => {
    const price = studioPrice(cost(mode === 'finish' ? 'kling-4.5' : model, mode === 'extend' ? seconds : (recipe?.seconds ?? 5)), via);
    const ok = await ui.confirm({
      title: mode === 'finish' ? 'Make this draft the full 1080p shot?' : mode === 'redo' ? 'Make a new take of this shot?' : `Make this shot ${nearest(model, seconds)} s longer?`,
      body: mode === 'finish' ? `Keo makes this same clip in 1080p: the motion and sound you see now are kept, nothing new is filmed. It goes in the draft’s place. About ${price}.` :
        mode === 'redo'
          ? `Keo films the same shot again from its start picture${prompt.trim() ? ', with your new words' : ''}. The new take goes in this clip’s place; the old one stays in your media. About ${price}.`
          : `Keo takes this clip’s last frame and films what happens next${prompt.trim() ? ` (“${prompt.trim().slice(0, 80)}”)` : ''}. It goes right after this clip, and what follows moves along. About ${price}.`,
      confirmLabel: `${mode === 'finish' ? 'Make it 1080p' : mode === 'redo' ? 'New take' : 'Extend'} (about ${price})`,
    });
    if (!ok) return;
    setBusy(mode);
    try {
      const r = await invoke('studio:shotAgain', { id: projectId, clip: clip.id, mode, ...(prompt.trim().length >= 3 ? { prompt: prompt.trim() } : {}), ...(mode === 'extend' ? { seconds } : {}) });
      ai.refresh();
      ui.toast(r.pending ? 'It is being made: it lands on the timeline by itself when ready.' : r.cached ? 'Made before: used again, nothing paid.' : mode === 'finish' ? 'The 1080p shot is in the draft’s place.' : mode === 'redo' ? 'The new take is in place.' : 'The shot is longer now.', 'success');
      setPrompt('');
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section title="Redo or extend with AI">
      {!ready && <p className="small muted">Needs your Keo account: sign in under Settings → Providers → Keo account.</p>}
      <textarea
        className="textarea"
        rows={2}
        maxLength={2000}
        value={prompt}
        placeholder={recipe ? 'What should change? (optional: empty keeps the same words)' : 'What happens next in the shot?'}
        onChange={(e) => setPrompt(e.target.value)}
        disabled={!!busy}
      />
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {draft && recipe && (
          <button className="btn sm primary" disabled={!ready || !!busy} onClick={() => void go('finish')} title="Make this same clip 1080p: the motion you see is kept">
            {busy === 'finish' ? <span className="spinner tiny" /> : <Icon name="sparkle" size={13} />} Make it 1080p (about {studioPrice(cost('kling-4.5', recipe.seconds), via)})
          </button>
        )}
        {recipe && (
          <button className="btn sm" disabled={!ready || !!busy} onClick={() => void go('redo')} title="Film this shot again from its start picture: a new take in the same place">
            {busy === 'redo' ? <span className="spinner tiny" /> : <Icon name="retry" size={13} />} New take (about {studioPrice(cost(model, recipe.seconds), via)})
          </button>
        )}
        <button className="btn sm" disabled={!ready || !!busy || (!recipe && prompt.trim().length < 3)} onClick={() => void go('extend')} title="Film what happens next, from this clip's last frame">
          {busy === 'extend' ? <span className="spinner tiny" /> : <Icon name="plus" size={13} />} Extend {nearest(model, seconds)} s (about {studioPrice(cost(model, seconds), via)})
        </button>
      </div>
      <label className="insp-num">
        <span>Extend by: {nearest(model, seconds)} s</span>
        <input type="range" min={3} max={most} step={1} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} disabled={!!busy} />
      </label>
      {recipe && <p className="small muted">Take {recipe.take + 1} of this AI shot.</p>}
      <p className="small muted">Keo looks at every new clip: one that comes back broken (warped faces, melting objects) is made once more, for the same price again.</p>
    </Section>
  );
}
