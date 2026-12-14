import { describe, expect, it } from 'vitest';
import { deadEndReply } from '../src/main/agent/workPlan';

describe('A reply that stops at "sign in first"', () => {
  it('is caught when it offers no other way (the Spotify reply from the round)', () => {
    expect(deadEndReply('Spotify’s Afrobeats results are open, but playback is disabled while you’re signed out. Sign in to Spotify in the browser and you’ll be able to play the tracks.', false)).toBe(true);
    expect(deadEndReply('Word isn’t installed on this PC, so I can’t open it.', false)).toBe(true);
  });

  it('is fine when another way is offered, the user gets buttons, or nothing is blocked', () => {
    expect(deadEndReply('Spotify needs you to sign in. I can play it on YouTube instead — want me to?', false)).toBe(false);
    expect(deadEndReply('Spotify needs you to sign in to play.', true)).toBe(false);
    expect(deadEndReply('Done — Calculator shows 12,675.', false)).toBe(false);
    expect(deadEndReply('I installed the update and restarted the app.', false)).toBe(false);
  });
});

describe('A question at the end of a build reply', () => {
  it('a real question the work waits on is not held up; "it is ready, want more?" is', async () => {
    const { waitsOnAnswer } = await import('../src/main/agent/agentService');
    expect(waitsOnAnswer('Which payment provider should the shop use?')).toBe(true);
    expect(waitsOnAnswer('Your racing game is ready! Want me to add engine sounds?')).toBe(false);
    expect(waitsOnAnswer('I built the shop. Should I add a blog too?')).toBe(false);
    expect(waitsOnAnswer('The shop is done.')).toBe(false);
  });
});
