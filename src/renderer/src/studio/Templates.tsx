import { useCallback, useEffect, useState } from 'react';
import type { Project } from '@shared/studio';
import { rhythm, type Recipe, type SharedRecipe } from '@shared/studioRecipe';
import { Icon } from '../components/Icon';
import { useUi } from '../components/ui';
import { errText, invoke, subscribe } from '../lib/api';
import { LibraryShare } from './LibraryShare';

/**
 * Templates: a video whose edit the user likes is learned as a recipe (its cuts and rhythm, camera
 * and screen shots, captions, end card and sound), kept for every project, and made again with
 * this project's clips, by a click or by Keo.
 */

const KIND_LABEL: Record<Recipe['shots'][number]['kind'], string> = { camera: 'camera', screen: 'screen', graphic: 'graphic', 'end-card': 'end card' };

export function Templates({ project, onAskKeo }: { project: Project; onAskKeo: (text: string) => void }) {
  const ui = useUi();
  const videos = project.assets.filter((a) => a.kind === 'video');
  const [source, setSource] = useState('');
  const [list, setList] = useState<Recipe[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [endText, setEndText] = useState('');
  const [view, setView] = useState<'mine' | 'library'>('mine');
  const load = useCallback(() => void invoke('studio:templates', {}).then(setList).catch(() => undefined), []);
  useEffect(load, [load]);
  // An automatic share (or its Undo) changes a template's state.
  useEffect(() => subscribe('studio:dna', (e) => e.shared?.kind === 'template' && load()), [load]);
  const share = async (r: Recipe, on: boolean) => {
    setBusy(`share:${r.id}`);
    try {
      await (on ? invoke('studio:shareTemplate', { recipe: r.id }) : invoke('studio:unshareTemplate', { recipe: r.id }));
      ui.toast(on ? `“${r.name}” is in the Keo library.` : `“${r.name}” is private again.`, 'success');
      load();
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const chosen = source || videos.at(-1)?.id || '';
  const learn = async () => {
    if (!chosen) return;
    setBusy('learn');
    try {
      const r = await invoke('studio:learnTemplate', { id: project.id, assetId: chosen });
      ui.toast(`Learned “${r.name}”: ${r.shots.length} shots, a cut every ${rhythm(r).median.toFixed(1)} s.`, 'success');
      load();
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const make = async (r: Recipe) => {
    setBusy(r.id);
    try {
      const out = await invoke('studio:applyTemplate', { id: project.id, recipe: r.id, ...(endText.trim() ? { endText: endText.trim() } : {}) });
      ui.toast(`Edited like “${r.name}”: ${out.cutaways} cutaways${out.music ? `, music “${out.music}”` : ''}${out.needsWords ? '. Add captions next (Captions → Auto captions).' : '.'}`, 'success');
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="studio-card templates">
      <div className="studio-pane-head">
        <span>Templates</span>
      </div>
      <div className="chip-row">
        <button className={`chip-btn ${view === 'mine' ? 'on' : ''}`} onClick={() => setView('mine')}>
          My templates
        </button>
        <button className={`chip-btn ${view === 'library' ? 'on' : ''}`} onClick={() => setView('library')}>
          Keo library
        </button>
      </div>
      {view === 'library' ? (
        <SharedTemplates
          busy={busy}
          onUse={async (s) => {
            setBusy(`lib:${s.id}`);
            try {
              const r = await invoke('studio:saveSharedTemplate', { sharedId: s.id });
              load();
              setBusy(null);
              await make(r);
            } catch (e) {
              ui.error(errText(e));
              setBusy(null);
            }
          }}
        />
      ) : (
        <>
      <LibraryShare what="templates" />
      <p className="small muted">Import a video whose edit you like, then learn it. Keo can make the same edit with your own clips: your talking video, your screen recordings, captions, look, end card and sound.</p>
      {videos.length > 0 ? (
        <div className="tpl-learn">
          <select className="select" value={chosen} onChange={(e) => setSource(e.target.value)} aria-label="Template video">
            {videos.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <button className="btn sm primary" disabled={!!busy} onClick={() => void learn()} title="Measure its cuts, rhythm, shot kinds and sound on this PC">
            {busy === 'learn' ? <span className="spinner tiny" /> : <Icon name="sparkle" size={13} />} {busy === 'learn' ? 'Learning…' : 'Learn'}
          </button>
        </div>
      ) : (
        <p className="small muted">Import the template video first (Media → Import).</p>
      )}
      {chosen && (
        <button
          className="btn sm"
          onClick={() => {
            const name = videos.find((a) => a.id === chosen)?.name ?? 'the template';
            onAskKeo(`Study “${name}” carefully (study_template), learn it as a template with what you see (captions, look, end card, shot kinds), then edit my other clips exactly like it: my talking video carries the voice, my screen recordings cut in at its rhythm, captions in its style, its look, its end card and music and sound effects from my library. Ask me for the end card text first.`);
          }}
        >
          Ask Keo to edit like this video
        </button>
      )}
      {list.length > 0 && (
        <>
          <label className="insp-num wide" style={{ marginTop: 10 }}>
            <span>End card text (website or handle)</span>
            <input className="input" value={endText} maxLength={120} placeholder="e.g. keo.app" onChange={(e) => setEndText(e.target.value)} />
          </label>
          <ul className="tpl-list">
            {list.map((r) => {
              const rh = rhythm(r);
              const kinds = [...new Set(r.shots.map((s) => KIND_LABEL[s.kind]))].join(', ');
              return (
                <li key={r.id}>
                  <div className="grow">
                    <strong>{r.name}</strong>
                    <span className="small muted">
                      {r.shots.length} shots · a cut every {rh.median.toFixed(1)} s · {kinds}
                      {r.captions.on ? ' · captions' : ''}
                      {r.endCard.on ? ' · end card' : ''}
                      {r.audio.music ? ' · music' : ''}
                      {r.audio.whooshOnCuts ? ' · whooshes' : ''}
                    </span>
                  </div>
                  <button className="btn sm primary" disabled={!!busy} onClick={() => void make(r)} title="Make this edit with this project’s clips (you watch it happen)">
                    {busy === r.id ? <span className="spinner tiny" /> : null} Use
                  </button>
                  {!r.fromLibrary && (
                    <button
                      className={`btn sm ${r.sharing?.published ? '' : 'ghost'}`}
                      disabled={!!busy}
                      onClick={() => void share(r, !r.sharing?.published)}
                      title={r.sharing?.published ? 'In the Keo library — click to make it private' : 'Share to the Keo library (only the editing, never your video)'}
                    >
                      {busy === `share:${r.id}` ? <span className="spinner tiny" /> : <Icon name={r.sharing?.published ? 'check' : 'globe'} size={12} />} {r.sharing?.published ? 'Shared' : 'Share'}
                    </button>
                  )}
                  <button className="btn icon sm ghost" title="Forget this template" onClick={() => void invoke('studio:deleteTemplate', { recipe: r.id }).then(load).catch((e) => ui.error(errText(e)))}>
                    <Icon name="x" size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
        </>
      )}
    </div>
  );
}

/** Templates other Keo users shared: one tap saves it and makes the edit with this project's clips. */
function SharedTemplates({ busy, onUse }: { busy: string | null; onUse: (s: SharedRecipe) => void }) {
  const ui = useUi();
  const [q, setQ] = useState('');
  const [items, setItems] = useState<SharedRecipe[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const search = useCallback((query: string) => {
    setError(null);
    void invoke('studio:sharedTemplates', { query }).then(setItems, (e) => {
      setItems([]);
      setError(errText(e));
    });
  }, []);
  useEffect(() => search(''), [search]);
  return (
    <div className="tpl-library">
      <input className="input" value={q} placeholder="Search templates (podcast, product, fast cuts…)" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search(q)} />
      {error && <p className="small muted">{error}</p>}
      {items === null ? (
        <p className="small muted">Loading the Keo library…</p>
      ) : !items.length && !error ? (
        <p className="small muted">No shared templates found yet.</p>
      ) : (
        <ul className="tpl-list">
          {items.map((s) => (
            <li key={s.id}>
              <div className="grow">
                <strong>{s.name}</strong>
                <span className="small muted">
                  {s.shots} shots · {Math.round(s.seconds)} s · {s.aspect}
                  {s.saves ? ` · used ${s.saves}×` : ''}
                  {s.mine ? ' · yours' : ''}
                </span>
              </div>
              <button className="btn sm primary" disabled={!!busy} onClick={() => onUse(s)} title="Make this edit with this project’s clips (it is saved to your templates too)">
                {busy === `lib:${s.id}` ? <span className="spinner tiny" /> : null} Use
              </button>
              {!s.mine && (
                <button
                  className="btn icon sm ghost"
                  title="Report this template"
                  onClick={() =>
                    void ui.prompt({ title: `Report “${s.name}”`, label: 'What is wrong with it?', confirmLabel: 'Report' }).then((reason) => reason?.trim() && void invoke('studio:reportSharedTemplate', { sharedId: s.id, reason: reason.trim() }).then(() => ui.toast('Thanks — Keo’s team will look at it.', 'success'), (e) => ui.error(errText(e))))
                  }
                >
                  <Icon name="warn" size={12} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
