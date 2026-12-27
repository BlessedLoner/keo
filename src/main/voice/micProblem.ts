import type { MicProblem } from '../../shared/ipc';

/** What Keo says when it cannot use the microphone. */
export const MIC_PROBLEM: Record<MicProblem, string> = {
  blocked: 'Windows is not letting Keo use the microphone. Turn it on in Settings, Privacy and security, Microphone, then try again.',
  missing: 'Keo cannot find a microphone. Plug one in, then try again.',
  lost: 'The microphone was unplugged or switched off, so Keo cannot hear you. Check it, then try again.',
  failed: 'Keo could not open the microphone. Another app may be using it. Close that app, then try again.',
};
