import { describe, expect, it } from 'vitest';
import { ProgressTracker, stoppedNote, targetOf, type RoundAction } from '../src/main/agent/progress';

const act = (capabilityId: string, o: Partial<RoundAction> = {}): RoundAction => ({ capabilityId, outcome: 'executed', readOnly: false, verified: false, target: null, errorCode: null, ...o });
const look = () => act('screen.look', { readOnly: true });
const fail = (capabilityId: string, errorCode = 'element_not_found') => act(capabilityId, { outcome: 'failed', errorCode });

describe('knowing when a task is getting somewhere', () => {
  it('never stops after one or two failures: trying again and trying something else are fine', () => {
    const t = new ProgressTracker();
    expect(t.round(0, [fail('computer.click')])).toEqual({ kind: 'ok' });
    expect(t.round(0, [fail('computer.click', 'target_obscured')])).toEqual({ kind: 'ok' });
    expect(t.round(0, [act('desktop.invoke_element', { target: '123' })])).toEqual({ kind: 'ok' });
    expect(t.progress).toBe(1);
  });

  it('looking again, or small variations of the same move, are not progress', () => {
    const t = new ProgressTracker({ stallRounds: 3 });
    t.round(0, [act('computer.drag')]); // the first drag is new
    expect(t.round(0, [look()])).toEqual({ kind: 'ok' });
    expect(t.round(0, [act('computer.drag')])).toEqual({ kind: 'ok' }); // another drag: same move
    const v = t.round(0, [look(), act('computer.drag')]);
    expect(v.kind).toBe('reflect');
  });

  it('after many rounds with nothing new it first steps back and rethinks, naming the paths that keep failing', () => {
    const t = new ProgressTracker({ stallRounds: 4 });
    t.round(0, [act('desktop.draw_picture', { target: 'paint' })]);
    const out = [1, 2, 3, 4].map(() => t.round(0, [fail('desktop.draw_picture', 'picture_failed'), look()]));
    expect(out.slice(0, 3).every((v) => v.kind === 'ok')).toBe(true);
    const v = out[3]!;
    expect(v.kind).toBe('reflect');
    if (v.kind === 'reflect') {
      expect(v.note).toMatch(/genuinely different approach/);
      expect(v.note).toMatch(/desktop\.draw_picture failed 4× \(picture_failed\)/);
      expect(v.note).toMatch(/ask them plainly/);
    }
  });

  it('only stops when stepping back brought nothing either — about twice the window, never early', () => {
    const t = new ProgressTracker({ stallRounds: 4 });
    const kinds: string[] = [];
    for (let k = 0; k < 8; k++) kinds.push(t.round(0, [look()]).kind);
    expect(kinds).toEqual(['ok', 'ok', 'ok', 'reflect', 'ok', 'ok', 'ok', 'stop']);
  });

  it('real progress resets everything: a long task that keeps moving runs as long as it needs', () => {
    const t = new ProgressTracker({ stallRounds: 3 });
    for (let k = 0; k < 2; k++) expect(t.round(0, [look()]).kind).toBe('ok');
    // A checklist step finished: moving again.
    expect(t.round(1, [look()]).kind).toBe('ok');
    for (let k = 0; k < 2; k++) expect(t.round(1, [look()]).kind).toBe('ok');
    // A build writing a new file each round never stalls.
    for (let k = 0; k < 40; k++) expect(t.round(1, [act('build.write_file', { target: `src/page${k}.html` })]).kind).toBe('ok');
    // The same action confirmed to work is progress too (typing into many fields, each checked).
    for (let k = 0; k < 10; k++) expect(t.round(1, [act('computer.type', { verified: true })]).kind).toBe('ok');
  });

  it('finds what an action acted on, never coordinates or text', () => {
    expect(targetOf({ path: 'C:\\site\\index.html', content: 'x' })).toBe('C:\\site\\index.html');
    expect(targetOf({ target: { hwnd: '525458', processName: 'mspaint' }, from: [1, 2] })).toBe('525458');
    expect(targetOf({ x: 10, y: 20 })).toBeNull();
  });

  it('tells the user plainly what it tried when it stops', () => {
    const note = stoppedNote(['desktop.draw_picture', 'computer.drag', 'computer.drag'], (id) => ({ 'desktop.draw_picture': 'Draw a picture', 'computer.drag': 'Drag' })[id] ?? id);
    expect(note).toMatch(/tried Draw a picture, Drag/);
    expect(note).toMatch(/Say “continue”/);
  });
});

describe('new windows after an action', () => {
  it("an app's own panel or menu (Paint's size sliders) is normal; a real dialog is a decision point", async () => {
    const { newWindowNote } = await import('../src/main/capabilities/advanced');
    expect(newWindowNote(['Pop-upHost'])).toMatch(/carry on/);
    expect(newWindowNote(['Pop-upHost'])).not.toMatch(/decision point/);
    expect(newWindowNote(['Save As'])).toMatch(/“Save As” — treat it as a decision point/);
    expect(newWindowNote(['Pop-upHost', 'Save As'])).toMatch(/decision point/);
    expect(newWindowNote([])).toBe('');
  });
});
