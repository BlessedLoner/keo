import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileSearch } from '../src/main/files/fileSearch';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe('Finding files in one folder with no words', () => {
  it('lists the biggest files in a folder the index knows nothing about ("the three biggest files in Downloads")', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'keo-fs-'));
    dirs.push(root);
    const downloads = path.join(root, 'Downloads');
    fs.mkdirSync(downloads);
    fs.writeFileSync(path.join(downloads, 'small.txt'), 'a');
    fs.writeFileSync(path.join(downloads, 'big.pdf'), Buffer.alloc(5000));
    fs.writeFileSync(path.join(downloads, 'mid.jpg'), Buffer.alloc(800));
    fs.writeFileSync(path.join(root, 'elsewhere.bin'), Buffer.alloc(9000));
    // An index that has nothing for this folder: Keo falls back to looking at the folder itself.
    const search = new FileSearch({ index: { query: async () => [] }, roots: () => [root], excluded: () => [] });
    const r = await search.search({ text: '', kind: 'any', folder: downloads, sort: 'largest', limit: 3 }, new AbortController().signal);
    expect(r.hits.map((h) => h.name)).toEqual(['big.pdf', 'mid.jpg', 'small.txt']);
    const newest = await search.search({ text: '', kind: 'picture', folder: downloads, sort: 'newest', limit: 1 }, new AbortController().signal);
    expect(newest.hits.map((h) => h.name)).toEqual(['mid.jpg']);
  });
});
