import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeForSending, filesInFolder, sendBatch, type BatchProgress } from '../src/main/remote/sendBatch';
import { FILE_MAX_BYTES_PIECES } from '../src/shared/remoteProtocol';
import { INVOKE_CHANNELS, pushChannels } from '../src/shared/channels';

// Settings → Phone → "Send to your phone". No network: the phone link is a fake that records what it was given.
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keo-send-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const file = (name: string, bytes = 10) => {
  const p = path.join(dir, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.alloc(bytes, 1));
  return p;
};

describe('Send to your phone', () => {
  it('a folder adds the files directly inside it, in name order, without sub-folders or hidden and system files', () => {
    file('pack/2 - Shareholders.docx');
    file('pack/10 - Notes.docx');
    file('pack/0 - Review.docx');
    file('pack/.hidden');
    file('pack/desktop.ini');
    file('pack/~$owner.docx');
    file('pack/old/archived.docx');
    expect(filesInFolder(path.join(dir, 'pack')).map((p) => path.basename(p))).toEqual(['0 - Review.docx', '2 - Shareholders.docx', '10 - Notes.docx']);
  });

  it('checks every file before anything is sent: too big, empty and missing files are marked, duplicates dropped', () => {
    const ok = file('deck.pdf', 2048);
    const empty = file('empty.txt', 0);
    const big = path.join(dir, 'film.mp4');
    fs.writeFileSync(big, '');
    fs.truncateSync(big, FILE_MAX_BYTES_PIECES + 1);
    const items = describeForSending([ok, ok.toUpperCase(), empty, big, path.join(dir, 'gone.png')]);
    expect(items.map((i) => [i.name, i.problem ?? null])).toEqual([
      ['deck.pdf', null],
      ['empty.txt', 'The file is empty.'],
      ['film.mp4', 'Too big: files up to 200 MB can go to the phone.'],
      ['gone.png', 'It no longer exists.'],
    ]);
    expect(items[0]!.size).toBe(2048);
  });

  it('caps one pick at 50 files', () => {
    for (let i = 0; i < 60; i++) file(`many/f${i}.txt`);
    expect(describeForSending([path.join(dir, 'many')])).toHaveLength(50);
  });

  it('sends the good files one at a time with progress, reports the rest, and one failure does not stop the others', async () => {
    const a = file('a.docx', 100);
    const b = file('b.docx', 200);
    const c = file('c.jpg', 300);
    const empty = file('empty.txt', 0);
    const order: string[] = [];
    const progress: BatchProgress[] = [];
    const out = await sendBatch(
      [a, b, empty, c],
      async (f, onProgress) => {
        order.push(path.basename(f));
        if (f === b) throw new Error('Keo Cloud is busy.');
        onProgress(50);
        return { name: path.basename(f), size: fs.statSync(f).size, phone: 'Redmi 8A' };
      },
      (p) => progress.push(p),
    );
    expect(order).toEqual(['a.docx', 'b.docx', 'c.jpg']);
    expect(out.sent).toEqual([
      { name: 'a.docx', size: 100 },
      { name: 'c.jpg', size: 300 },
    ]);
    expect(out.failed).toEqual([
      { name: 'empty.txt', error: 'The file is empty.' },
      { name: 'b.docx', error: 'Keo Cloud is busy.' },
    ]);
    expect(out.phone).toBe('Redmi 8A');
    expect(progress.filter((p) => p.name === 'c.jpg').map((p) => [p.n, p.of, p.done])).toEqual([
      [3, 3, 0],
      [3, 3, 50],
      [3, 3, 300],
    ]);
  });

  it('sends nothing when nothing can be sent', async () => {
    let calls = 0;
    const out = await sendBatch([path.join(dir, 'missing.pdf')], async () => (calls++, { name: '', size: 0, phone: '' }));
    expect(calls).toBe(0);
    expect(out.sent).toEqual([]);
    expect(out.failed).toHaveLength(1);
  });

  it('the settings card has its channels registered', () => {
    for (const c of ['remote:pickToSend', 'remote:checkToSend', 'remote:sendFiles', 'remote:sendProgress']) expect([...INVOKE_CHANNELS, ...pushChannels] as string[]).toContain(c);
  });
});
