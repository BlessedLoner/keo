import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { FILE_MAX_BYTES_PIECES } from '../../shared/remoteProtocol';
import { CapabilityError, defineCapability, type AnyCapability } from './types';

/**
 * Keo Remote's file tool: Keo on the PC sends a file to the user's phone (an exported video, a
 * document it made). The file goes through Keo Cloud (kept until the phone takes it, at most 24
 * hours), so it always asks first, like any data leaving the PC.
 */
export interface PhoneDeps {
  send(file: string): Promise<{ name: string; size: number; phone: string }>;
  /** Why it cannot run now (Keo Remote off, no phone), or null. */
  unavailable(): string | null;
  phoneName(): string | null;
}

export function phoneCapabilities(d: PhoneDeps): AnyCapability[] {
  return [
    defineCapability({
      id: 'phone.send_file',
      version: '1.0.0',
      title: 'Send a file to your phone',
      description: 'Send a file on this PC (up to 200 MB: a picture, an exported video, a document) to the user’s phone, where it shows in the Keo app to save or share. Use it when the user asks for a file on their phone ("send me the video", "put it on my phone").',
      input: z.object({ file: z.string().min(1).max(1000) }).strict(),
      output: z.object({ name: z.string(), size: z.number(), phone: z.string() }),
      risk: 'medium',
      // Data leaves the PC: the user approves every send (on the PC or with the PIN on the phone).
      approval: 'always',
      permissions: [],
      consequential: true,
      idempotent: false,
      timeoutMs: 5 * 60_000,
      maxAttempts: 1,
      modelVisible: true,
      verificationPolicy: 'Keo Cloud checks the whole file (size and SHA-256) before the phone is told.',
      unavailableReason: () => d.unavailable(),
      autonomy: () => ({ tier: 'important' as const, reason: 'the file leaves this PC (through Keo Cloud to your phone)' }),
      precheck: (i) => {
        const f = path.resolve(i.file);
        if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return 'That file does not exist.';
        if (fs.statSync(f).size > FILE_MAX_BYTES_PIECES) return `Files up to ${FILE_MAX_BYTES_PIECES / 1024 / 1024} MB can be sent to the phone.`;
        return null;
      },
      preview: (i) => ({ summary: `Send ${path.basename(i.file)} to your phone`, target: d.phoneName(), consequences: [`${path.resolve(i.file)}`, 'It waits in Keo Cloud until your phone takes it (at most 24 hours), then is deleted there.'], dataExport: 'The file goes through Keo Cloud to your phone.' }),
      auditView: (i) => ({ file: path.basename(i.file) }),
      execute: async (i) => {
        try {
          return await d.send(path.resolve(i.file));
        } catch (e) {
          throw new CapabilityError('send_failed', e instanceof Error ? e.message : String(e), { dispatched: 'unknown' });
        }
      },
    }),
  ];
}
