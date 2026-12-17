import { useEffect, useState } from 'react';
import type { AgentView } from '@shared/ipc';
import { Icon } from '../components/Icon';
import { useUi } from '../components/ui';
import { errText, invoke } from '../lib/api';
import { useInvoke } from '../lib/hooks';

const NEEDS: Record<NonNullable<AgentView['needsYou']>['kind'], string> = {
  captcha: 'an “are you human?” check',
  code: 'a one-time code',
  sign_in: 'signing in',
};

/** A helper's window, as a live picture (a new one every two seconds while it works). */
function LivePicture({ a, big }: { a: AgentView; big: boolean }) {
  const [shot, setShot] = useState<{ jpeg: string; url: string } | null>(null);
  const working = a.state === 'running';
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const s = await invoke('agents:shot', { id: a.id }).catch(() => null);
      if (!stop && s) setShot({ jpeg: s.jpeg, url: s.url });
    };
    void tick();
    if (!working) return () => (stop = true);
    const t = setInterval(() => void tick(), big ? 1200 : 2500);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [a.id, working, big]);
  if (!shot) return <div className="agent-shot empty">{working ? 'Opening its window…' : 'No picture'}</div>;
  return <img className={`agent-shot${big ? ' big' : ''}`} src={`data:image/jpeg;base64,${shot.jpeg}`} alt={`What the helper sees on ${a.site ?? 'the page'}`} />;
}

function AgentCard({ a }: { a: AgentView }) {
  const ui = useUi();
  const [big, setBig] = useState(false);
  const active = a.state === 'running' || a.state === 'queued' || a.state === 'paused';
  const act = async (what: 'agents:takeOver' | 'agents:handBack' | 'agents:stop') => {
    try {
      await invoke(what, { id: a.id });
    } catch (e) {
      ui.error(errText(e));
    }
  };
  return (
    <div className={`card agent-card${a.needsYou ? ' needs' : ''}`}>
      <div className="row">
        <Icon name="globe" size={16} />
        <strong className="grow">{a.title}</strong>
        {a.needsYou ? <span className="chip warn">Needs you</span> : a.asking ? <span className="chip warn">Needs your yes</span> : a.takenOver ? <span className="chip warn">You have it</span> : <span className={`chip ${active ? 'ok' : ''}`}>{active ? (a.state === 'queued' ? 'Waiting' : 'Working') : a.state === 'completed' ? 'Done' : a.state === 'cancelled' ? 'Stopped' : 'Ended'}</span>}
      </div>
      <div className="muted small" style={{ margin: '4px 0 8px' }}>
        {a.status}
        {a.site ? ` · ${a.site}` : ''}
      </div>
      {a.needsYou && (
        <div className="banner warn" style={{ marginBottom: 8 }}>
          <Icon name="warn" size={14} />
          <span className="grow">
            It reached {NEEDS[a.needsYou.kind]} on {a.needsYou.site}. Keo never does that part: take over, do it in the window, then hand back.
          </span>
        </div>
      )}
      {a.state !== 'queued' && (
        <button className="agent-shot-btn" onClick={() => setBig(!big)} title={big ? 'Smaller' : 'Watch it bigger'}>
          <LivePicture a={a} big={big} />
        </button>
      )}
      {active && (
        <div className="row" style={{ gap: 6, marginTop: 8 }}>
          {a.takenOver || a.needsYou ? (
            <>
              {!a.takenOver && (
                <button className="btn sm primary" onClick={() => void act('agents:takeOver')}>
                  Take over
                </button>
              )}
              <button className="btn sm primary" onClick={() => void act('agents:handBack')} title="The window goes back out of the way and the helper carries on">
                Hand back
              </button>
            </>
          ) : (
            <button className="btn sm" onClick={() => void act('agents:takeOver')} title="Brings the helper’s window onto your screen; it waits until you hand back">
              Take over
            </button>
          )}
          <span className="grow" />
          <button className="btn sm danger" onClick={() => void act('agents:stop')}>
            Stop
          </button>
        </div>
      )}
      {!active && a.result && <div className="small agent-result">{a.result.slice(0, 600)}</div>}
    </div>
  );
}

function NewHelper({ onClose }: { onClose: () => void }) {
  const ui = useUi();
  const [task, setTask] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    const t = task.trim();
    if (t.length < 10) return;
    setBusy(true);
    try {
      await invoke('agents:start', { task: t, title: t.replace(/\s+/g, ' ').slice(0, 60) });
      onClose();
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card" style={{ marginBottom: 8 }}>
      <label className="small muted" htmlFor="helper-task">
        What should the helper do? (with the website when you know it)
      </label>
      <textarea id="helper-task" className="input" rows={3} value={task} onChange={(e) => setTask(e.target.value)} placeholder="Apply for the marketing assistant job at jobs.example.com with my CV" />
      <div className="row" style={{ gap: 6, marginTop: 6 }}>
        <span className="small muted grow">It fills forms from Settings → My details and asks you before submitting anything.</span>
        <button className="btn sm" onClick={onClose}>
          Cancel
        </button>
        <button className="btn sm primary" disabled={busy || task.trim().length < 10} onClick={() => void go()}>
          Start helper
        </button>
      </div>
    </div>
  );
}

/** Tasks → Keo Agents: every helper, live, with take over / hand back. */
export function AgentsPanel() {
  const q = useInvoke('agents:list', {}, { refreshOn: ['agents:changed', 'jobs:changed', 'tasks:changed'], pollMs: 10000 });
  const [adding, setAdding] = useState(false);
  const list = q.data ?? [];
  const shown = list.filter((a) => a.state === 'running' || a.state === 'queued' || a.state === 'paused' || (a.startedAt && Date.now() - Date.parse(a.startedAt) < 6 * 3600_000));
  return (
    <div style={{ marginBottom: 12 }}>
      <div className="row" style={{ marginBottom: 6 }}>
        <h3 style={{ margin: 0 }} className="grow">
          Keo Agents
        </h3>
        <button className="btn sm" onClick={() => setAdding(true)} title="A helper that works on websites in its own window while you do other things">
          <Icon name="plus" size={12} /> New helper
        </button>
      </div>
      {adding && <NewHelper onClose={() => setAdding(false)} />}
      {!shown.length && !adding && <p className="small muted">Helpers work on websites in their own window while you do other things — applying for jobs, signing up, filling forms with your details. Ask in chat (“apply to these 3 jobs with my CV”) or press New helper.</p>}
      <div className="agent-grid">
        {shown.map((a) => (
          <AgentCard key={a.id} a={a} />
        ))}
      </div>
    </div>
  );
}
