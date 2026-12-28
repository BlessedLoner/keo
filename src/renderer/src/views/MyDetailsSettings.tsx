import { useEffect, useState } from 'react';
import type { MyDetails } from '@shared/myDetails';
import type { Settings } from '@shared/settings';
import { Icon } from '../components/Icon';
import { useUi } from '../components/ui';
import { errText, invoke } from '../lib/api';

type Patch = (p: Record<string, unknown>) => Promise<void>;
type Idea = { field: string; label: string; value: string; from: string };
const ADDRESS = new Set(['line1', 'city', 'region', 'postcode', 'country']);

function Field({ id, label, value, onChange, placeholder, wide, area }: { id: string; label: string; value: string; onChange: (v: string) => void; placeholder?: string; wide?: boolean; area?: boolean }) {
  return (
    <div className="field" style={wide ? { gridColumn: '1 / -1' } : undefined}>
      <label htmlFor={id}>{label}</label>
      {area ? (
        <textarea id={id} className="input" rows={3} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input id={id} className="input" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} autoComplete="off" />
      )}
    </div>
  );
}

const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '8px 12px' } as const;

/**
 * Settings → My details: what Keo Agents put into forms for the user. Kept only on this computer;
 * never passwords, card numbers or ID numbers (Keo refuses to keep those).
 */
export function MyDetailsSettings({ s, patch }: { s: Settings; patch: Patch }) {
  const ui = useUi();
  const [d, setD] = useState<MyDetails | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ideas, setIdeas] = useState<Idea[] | null>(null);
  const [ideaNote, setIdeaNote] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  useEffect(() => {
    void invoke('details:get', {}).then(setD);
  }, []);
  if (!d) return <div className="row muted"><span className="spinner" /> Loading…</div>;
  const set = (next: Partial<MyDetails>) => {
    setD({ ...d, ...next });
    setDirty(true);
  };
  const setAddr = (k: keyof MyDetails['address'], v: string) => set({ address: { ...d.address, [k]: v } });
  const save = async () => {
    setBusy(true);
    try {
      setD(await invoke('details:set', { details: d as unknown as Record<string, unknown> }));
      setDirty(false);
      ui.toast('Saved on this computer.');
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const pick = async (which: 'cv' | 'coverLetter') => {
    const r = await invoke('details:pickFile', { which }).catch(() => null);
    if (r?.path) set(which === 'cv' ? { cvFile: r.path } : { coverLetterFile: r.path });
  };
  const fileName = (p: string) => p.split(/[\\/]/).pop();
  const suggest = async () => {
    setLooking(true);
    setIdeaNote(null);
    try {
      const r = await invoke('details:suggest', {});
      setIdeas(r.suggestions);
      setIdeaNote(r.note);
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setLooking(false);
    }
  };
  const use = (list: Idea[]) => {
    let next = d;
    for (const i of list) next = ADDRESS.has(i.field) ? { ...next, address: { ...next.address, [i.field]: i.value } } : { ...next, [i.field]: i.value };
    setD(next);
    setDirty(true);
    setIdeas((cur) => (cur ?? []).filter((x) => !list.includes(x)));
  };
  return (
    <>
      <section className="card" aria-label="My details">
        <h3 style={{ marginTop: 0 }}>My details</h3>
        <div className="row" style={{ gap: 8, marginBottom: 6 }}>
          <span className="grow" />
          <button className="btn sm" disabled={looking} onClick={() => void suggest()} title="Keo suggests values from what it already knows about you; you choose which to use">
            <Icon name="sparkle" size={12} /> {looking ? 'Looking…' : 'Fill from what Keo knows'}
          </button>
        </div>
        {ideaNote && <p className="small muted">{ideaNote}</p>}
        {!!ideas?.length && (
          <div className="card" style={{ marginBottom: 10 }}>
            <div className="row" style={{ marginBottom: 6 }}>
              <strong className="grow">Keo suggests — use the ones that are right</strong>
              <button className="btn sm primary" onClick={() => use(ideas)}>Use all</button>
              <button className="btn sm" onClick={() => setIdeas(null)}>Dismiss</button>
            </div>
            {ideas.map((i) => (
              <div key={i.field} className="row" style={{ gap: 8, padding: '6px 0', borderTop: '1px solid var(--border, rgba(255,255,255,.08))' }}>
                <div className="grow">
                  <div>
                    <span className="muted small">{i.label}:</span> <strong>{i.value}</strong>
                  </div>
                  <div className="muted small">From {i.from}</div>
                </div>
                <button className="btn sm" onClick={() => use([i])}>Use</button>
                <button className="btn sm" onClick={() => setIdeas((cur) => (cur ?? []).filter((x) => x !== i))}>Skip</button>
              </div>
            ))}
            <p className="small muted" style={{ margin: '6px 0 0' }}>Nothing is saved until you press Save my details.</p>
          </div>
        )}
        <p className="small muted">
          What Keo Agents put into forms for you (job applications, sign-ups). Kept only on this computer. Never passwords, card numbers or ID numbers — you type those yourself, and Keo refuses to keep them. Nothing is submitted without your yes.
        </p>
        <div style={grid}>
          <Field id="md-name" label="Full name" value={d.fullName} onChange={(v) => set({ fullName: v })} />
          <Field id="md-pref" label="Preferred name" value={d.preferredName} onChange={(v) => set({ preferredName: v })} />
          <Field id="md-email" label="Email" value={d.email} onChange={(v) => set({ email: v })} />
          <Field id="md-phone" label="Phone" value={d.phone} onChange={(v) => set({ phone: v })} />
          <Field id="md-a1" label="Address" value={d.address.line1} onChange={(v) => setAddr('line1', v)} placeholder="Street and number" />
          <Field id="md-a2" label="Address line 2" value={d.address.line2} onChange={(v) => setAddr('line2', v)} />
          <Field id="md-city" label="City" value={d.address.city} onChange={(v) => setAddr('city', v)} />
          <Field id="md-region" label="State / region" value={d.address.region} onChange={(v) => setAddr('region', v)} />
          <Field id="md-post" label="Postcode / ZIP" value={d.address.postcode} onChange={(v) => setAddr('postcode', v)} />
          <Field id="md-country" label="Country" value={d.address.country} onChange={(v) => setAddr('country', v)} />
          <Field id="md-head" label="Headline" value={d.headline} onChange={(v) => set({ headline: v })} placeholder="Marketing assistant with 3 years in retail" wide />
          <Field id="md-sum" label="About me" value={d.summary} onChange={(v) => set({ summary: v })} wide area />
          <Field id="md-skills" label="Skills" value={d.skills} onChange={(v) => set({ skills: v })} placeholder="Excel, social media, customer service…" wide />
        </div>
      </section>

      <section className="card" aria-label="Work history">
        <div className="row">
          <h3 style={{ margin: 0 }} className="grow">Work history</h3>
          <button className="btn sm" onClick={() => set({ work: [...d.work, { title: '', company: '', from: '', to: '', details: '' }] })}>
            <Icon name="plus" size={12} /> Add a job
          </button>
        </div>
        {d.work.map((w, i) => (
          <div key={i} style={{ ...grid, marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border, rgba(255,255,255,.08))' }}>
            <Field id={`w-t${i}`} label="Job title" value={w.title} onChange={(v) => set({ work: d.work.map((x, j) => (j === i ? { ...x, title: v } : x)) })} />
            <Field id={`w-c${i}`} label="Company" value={w.company} onChange={(v) => set({ work: d.work.map((x, j) => (j === i ? { ...x, company: v } : x)) })} />
            <Field id={`w-f${i}`} label="From" value={w.from} placeholder="2022-03" onChange={(v) => set({ work: d.work.map((x, j) => (j === i ? { ...x, from: v } : x)) })} />
            <Field id={`w-to${i}`} label="To" value={w.to} placeholder="now" onChange={(v) => set({ work: d.work.map((x, j) => (j === i ? { ...x, to: v } : x)) })} />
            <Field id={`w-d${i}`} label="What you did" value={w.details} area wide onChange={(v) => set({ work: d.work.map((x, j) => (j === i ? { ...x, details: v } : x)) })} />
            <div style={{ gridColumn: '1 / -1' }}>
              <button className="btn sm danger" onClick={() => set({ work: d.work.filter((_, j) => j !== i) })}>Remove</button>
            </div>
          </div>
        ))}
      </section>

      <section className="card" aria-label="Education">
        <div className="row">
          <h3 style={{ margin: 0 }} className="grow">Education</h3>
          <button className="btn sm" onClick={() => set({ education: [...d.education, { course: '', school: '', from: '', to: '' }] })}>
            <Icon name="plus" size={12} /> Add
          </button>
        </div>
        {d.education.map((e, i) => (
          <div key={i} style={{ ...grid, marginTop: 10 }}>
            <Field id={`e-c${i}`} label="Course / degree" value={e.course} onChange={(v) => set({ education: d.education.map((x, j) => (j === i ? { ...x, course: v } : x)) })} />
            <Field id={`e-s${i}`} label="School" value={e.school} onChange={(v) => set({ education: d.education.map((x, j) => (j === i ? { ...x, school: v } : x)) })} />
            <Field id={`e-f${i}`} label="From" value={e.from} onChange={(v) => set({ education: d.education.map((x, j) => (j === i ? { ...x, from: v } : x)) })} />
            <Field id={`e-t${i}`} label="To" value={e.to} onChange={(v) => set({ education: d.education.map((x, j) => (j === i ? { ...x, to: v } : x)) })} />
            <div style={{ gridColumn: '1 / -1' }}>
              <button className="btn sm danger" onClick={() => set({ education: d.education.filter((_, j) => j !== i) })}>Remove</button>
            </div>
          </div>
        ))}
      </section>

      <section className="card" aria-label="Files and links">
        <h3 style={{ marginTop: 0 }}>CV, cover letter and links</h3>
        {(['cv', 'coverLetter'] as const).map((k) => {
          const f = k === 'cv' ? d.cvFile : d.coverLetterFile;
          return (
            <div key={k} className="row" style={{ gap: 8, marginBottom: 8 }}>
              <Icon name="file" size={14} />
              <span className="grow">
                {k === 'cv' ? 'CV' : 'Cover letter'}: {f ? <strong title={f}>{fileName(f)}</strong> : <span className="muted">none chosen</span>}
              </span>
              <button className="btn sm" onClick={() => void pick(k)}>Choose…</button>
              {f && <button className="btn sm" onClick={() => set(k === 'cv' ? { cvFile: '' } : { coverLetterFile: '' })}>Clear</button>}
            </div>
          );
        })}
        {d.links.map((l, i) => (
          <div key={i} style={grid}>
            <Field id={`l-l${i}`} label="Link name" value={l.label} placeholder="LinkedIn" onChange={(v) => set({ links: d.links.map((x, j) => (j === i ? { ...x, label: v } : x)) })} />
            <Field id={`l-u${i}`} label="Address" value={l.url} placeholder="https://…" onChange={(v) => set({ links: d.links.map((x, j) => (j === i ? { ...x, url: v } : x)) })} />
          </div>
        ))}
        <button className="btn sm" style={{ marginTop: 6 }} onClick={() => set({ links: [...d.links, { label: '', url: '' }] })}>
          <Icon name="plus" size={12} /> Add a link
        </button>
      </section>

      <section className="card" aria-label="Other answers">
        <h3 style={{ marginTop: 0 }}>Other answers forms often ask</h3>
        <p className="small muted">For example: notice period, right to work, salary hopes, how you heard about them.</p>
        {d.extra.map((x, i) => (
          <div key={i} style={grid}>
            <Field id={`x-l${i}`} label="Question" value={x.label} onChange={(v) => set({ extra: d.extra.map((y, j) => (j === i ? { ...y, label: v } : y)) })} />
            <Field id={`x-v${i}`} label="Your answer" value={x.value} onChange={(v) => set({ extra: d.extra.map((y, j) => (j === i ? { ...y, value: v } : y)) })} />
          </div>
        ))}
        <button className="btn sm" style={{ marginTop: 6 }} onClick={() => set({ extra: [...d.extra, { label: '', value: '' }] })}>
          <Icon name="plus" size={12} /> Add an answer
        </button>
      </section>

      <section className="card" aria-label="Helpers at once">
        <div className="row" style={{ gap: 8 }}>
          <label htmlFor="md-max" className="grow">Helpers working at once (each has its own browser window; more use more memory)</label>
          <select id="md-max" className="select" style={{ width: 80, flex: 'none' }} value={s.agent.maxHelpers} onChange={(e) => void patch({ agent: { maxHelpers: Number(e.target.value) } })}>
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </div>
      </section>

      <div className="row" style={{ position: 'sticky', bottom: 0, padding: '10px 0', gap: 8 }}>
        <span className="grow small muted">{dirty ? 'Not saved yet.' : d.updatedAt ? `Saved ${new Date(d.updatedAt).toLocaleString()}.` : ''}</span>
        <button className="btn primary" disabled={!dirty || busy} onClick={() => void save()}>
          Save my details
        </button>
      </div>
    </>
  );
}
