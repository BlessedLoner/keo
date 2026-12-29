/**
 * Composes one piece of Keo's own music in a process of its own, so Keo never stops answering while
 * it works, then ends. Keo starts it with Electron's utilityProcess. Arguments: one JSON object
 * ({ file, options }): the WAV to write and what to compose.
 */
import { composeTo, type ScoreOptions } from './studio/score';

const port = (process as unknown as { parentPort?: { postMessage(m: unknown): void } }).parentPort;
if (!port) throw new Error('Keo music process must be started by Keo.');
const { file, options } = JSON.parse(process.argv[process.argv.length - 1] ?? '{}') as { file: string; options: ScoreOptions };
composeTo(file, options).then(
  (r) => port.postMessage({ ok: true, ...r }),
  (e: unknown) => port.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) }),
);
