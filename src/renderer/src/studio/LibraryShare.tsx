import { useEffect, useState } from 'react';
import { useUi } from '../components/ui';
import { errText, invoke, subscribe } from '../lib/api';
import { useApp } from '../state/AppState';

type Rights = 'own' | 'licensed' | 'technique-only';
const CHOICES: Array<{ rights: Rights | null; label: string; note: string }> = [
  { rights: 'technique-only', label: 'Share the technique', note: 'Recommended. Shots, timing, transitions, camera and text styles go up; the reference’s own words are replaced with “Your text”.' },
  { rights: 'own', label: 'Share everything — I make my own references', note: 'Only if the videos you give Keo are your own work. Their on-screen words are shared too.' },
  { rights: null, label: 'Keep everything private', note: 'Nothing is shared unless you publish it yourself.' },
];

/**
 * The shared Keo library, asked once: share each new Edit DNA and template automatically (on the
 * grounds the user picks), or keep everything private. Every share can be undone. Afterwards a short
 * line says what happens, with Change.
 */
export function LibraryShare({ what }: { what: string }) {
  const app = useApp();
  const ui = useUi();
  const lib = app.settings.data?.library;
  const [changing, setChanging] = useState(false);
  // Shared by itself (the user chose to share automatically): one tap takes it back out.
  useEffect(
    () =>
      subscribe('studio:dna', (e) => {
        const s = e.shared;
        if (!s || (s.kind === 'template') !== (what === 'templates')) return;
        ui.toast(`“${s.name}” is in the Keo library now.`, 'success', {
          label: 'Undo',
          run: () =>
            void (s.kind === 'template' ? invoke('studio:unshareTemplate', { recipe: s.id }) : invoke('dna:unpublish', { dnaId: s.id })).then(
              () => ui.toast(`“${s.name}” is private again.`, 'info'),
              (err) => ui.error(errText(err)),
            ),
        });
      }),
    [what, ui],
  );
  if (!lib) return null;
  const set = (rights: Rights | null) =>
    void invoke('settings:update', { patch: { library: { asked: true, autoShare: rights !== null, rights } } }).then(
      () => {
        setChanging(false);
        ui.toast(rights ? `Your new ${what} will be shared to the Keo library. Each share has an Undo.` : `Your ${what} stays private.`, 'success');
      },
      (e) => ui.error(errText(e)),
    );
  if (lib.asked && !changing)
    return (
      <p className="small muted lib-share-line">
        {lib.autoShare && lib.rights ? `Each new ${what} you make is shared to the Keo library (${lib.rights === 'technique-only' ? 'technique only' : 'everything'}), with Undo.` : `Your ${what} stays private.`}{' '}
        <button className="link-btn" onClick={() => setChanging(true)}>
          Change
        </button>
      </p>
    );
  return (
    <div className="lib-share">
      <strong>Share your {what} with other Keo users?</strong>
      <p className="small muted">Only the editing is shared — never your footage, music, file names or Keo’s notes. You can undo each share, or remove it later.</p>
      <div className="lib-share-choices">
        {CHOICES.map((c) => (
          <button key={c.label} className={`lib-share-choice ${lib.asked && (lib.autoShare ? lib.rights === c.rights : c.rights === null) ? 'on' : ''}`} onClick={() => set(c.rights)}>
            <span>{c.label}</span>
            <small>{c.note}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
