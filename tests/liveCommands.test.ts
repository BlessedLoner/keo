import { describe, expect, it } from 'vitest';
import { effectOf, parseLive } from '../src/main/voice/liveCommands';

describe('Live mode: spoken sentences straight into steps (no AI model)', () => {
  it('opens, clicks, types, presses, scrolls', () => {
    expect(parseLive('Open Chrome.')).toEqual({ kind: 'open', app: 'Chrome' });
    expect(parseLive('okay now click the red button')).toEqual({ kind: 'click', target: 'the red button', how: 'click' });
    expect(parseLive('Double-click My Documents')).toEqual({ kind: 'click', target: 'My Documents', how: 'double_click' });
    expect(parseLive('type hello world in the box below the green section')).toEqual({ kind: 'type', text: 'hello world', target: 'the box below the green section' });
    expect(parseLive('Type my name in the second paragraph.')).toEqual({ kind: 'type', text: 'my name', target: 'the second paragraph' });
    expect(parseLive('write Dear John')).toEqual({ kind: 'type', text: 'Dear John', target: null });
    expect(parseLive('press enter')).toMatchObject({ kind: 'keys', combo: 'enter' });
    expect(parseLive('press control plus s')).toMatchObject({ kind: 'keys', combo: 'ctrl+s' });
    expect(parseLive('save')).toMatchObject({ kind: 'keys', combo: 'ctrl+s' });
    expect(parseLive('go back')).toMatchObject({ kind: 'keys', combo: 'alt+left' });
    expect(parseLive('scroll down a bit')).toEqual({ kind: 'scroll', direction: 'down', amount: 3 });
  });

  it('knows Live’s own words: stop, wait, carry on, yes, no', () => {
    expect(parseLive('stop live mode')).toEqual({ kind: 'control', what: 'stop_live' });
    expect(parseLive('wait')).toEqual({ kind: 'control', what: 'pause' });
    expect(parseLive('carry on')).toEqual({ kind: 'control', what: 'resume' });
    expect(parseLive('Yes, send it.')).toEqual({ kind: 'control', what: 'yes' });
    expect(parseLive('never mind')).toEqual({ kind: 'control', what: 'no' });
  });

  it('leaves real requests to the full agent', () => {
    expect(parseLive('find the cheapest flight to Accra next Friday and book it')).toBeNull();
    expect(parseLive('what is on my screen')).toBeNull();
  });

  it('names what a risky button does, for the approval question', () => {
    expect(effectOf('Send')).toBe('sends');
    expect(effectOf('Delete account')).toBe('deletes');
    expect(effectOf('Place order')).toBe('pays');
    expect(effectOf('Next')).toBeNull();
  });
});

describe('pauses the speech service writes as full stops', () => {
  it('"Type. Hello. World from Keo Live." is still a type step, with all the words', async () => {
    const { parseLive } = await import('../src/main/voice/liveCommands');
    expect(parseLive('Type. Hello. World from Keo Live.')).toEqual({ kind: 'type', text: 'Hello. World from Keo Live', target: null });
    expect(parseLive('Open, Notepad.')).toEqual({ kind: 'open', app: 'Notepad' });
  });
});
