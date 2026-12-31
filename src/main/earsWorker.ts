/**
 * Listens on this PC in a process of its own (Electron's utilityProcess): loads one speech model and
 * turns pieces of sound into words until Keo ends it. Nothing here uses the internet.
 */
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { EarModel, EarsFromWorker, EarsToWorker } from './studio/pcEars';

interface Recognizer {
  createStream(): { acceptWaveform(o: { sampleRate: number; samples: Float32Array }): void };
  decode(stream: unknown): void;
  getResult(stream: unknown): { text?: string; tokens?: string[]; timestamps?: number[]; durations?: number[] };
}

const port = (process as unknown as { parentPort?: { postMessage(m: EarsFromWorker): void; on(event: 'message', fn: (e: { data: EarsToWorker }) => void): void } }).parentPort;
if (!port) throw new Error('Keo’s listening process must be started by Keo.');

// The rest of the PC goes first: listening takes what is left over.
try {
  os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  /* runs at the normal speed */
}

function load(model: EarModel, dir: string): Recognizer {
  const sherpa = createRequire(__filename)('sherpa-onnx-node') as { OfflineRecognizer: new (config: unknown) => Recognizer };
  const at = (f: string) => path.join(dir, f);
  const common = { tokens: at('tokens.txt'), numThreads: Math.max(1, Math.min(6, os.cpus().length - 1)), provider: 'cpu', debug: 0 };
  return new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig:
      model === 'quick'
        ? { ...common, moonshine: { encoder: at('encoder_model.ort'), mergedDecoder: at('decoder_model_merged.ort') } }
        : { ...common, modelType: 'nemo_transducer', transducer: { encoder: at('encoder.int8.onnx'), decoder: at('decoder.int8.onnx'), joiner: at('joiner.int8.onnx') } },
  });
}

let recognizer: Recognizer | null = null;
port.on('message', ({ data: m }) => {
  try {
    if (m.type === 'load') {
      recognizer = load(m.model, m.dir);
      return port.postMessage({ type: 'ready' });
    }
    if (!recognizer) throw new Error('No model is loaded.');
    const started = Date.now();
    const pcm = new Int16Array(m.pcm.buffer, m.pcm.byteOffset, Math.floor(m.pcm.byteLength / 2));
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: m.rate, samples: Float32Array.from(pcm, (v) => v / 32768) });
    recognizer.decode(stream);
    const r = recognizer.getResult(stream);
    port.postMessage({ type: 'heard', id: m.id, text: r.text ?? '', tokens: r.tokens ?? [], times: r.timestamps ?? [], lasts: r.durations ?? [], ms: Date.now() - started });
  } catch (e) {
    port.postMessage({ type: 'failed', id: m.type === 'hear' ? m.id : null, error: e instanceof Error ? e.message : String(e) });
  }
});
