import { describe, expect, it } from 'vitest';
import { headerMatches, sameChat } from '../src/main/desktop/whatsapp';

describe('Recognising the same WhatsApp chat', () => {
  it('matches names with emoji and flags, whether WhatsApp shows them as text or as pictures', () => {
    // The chat list has the emoji in the title; the header drew them as pictures (gone from the text).
    expect(headerMatches('Läñ-ZôPabs', 'Läñ-Zô🇰🇼Pabs🤑')).toBe(true);
    expect(headerMatches('Läñ-Zô🇰🇼Pabs🤑', 'Läñ-Zô🇰🇼Pabs🤑')).toBe(true);
    expect(headerMatches('Joy 💐', 'Joy')).toBe(true);
  });

  it('matches phone numbers however they are grouped or marked for right-to-left text', () => {
    expect(headerMatches('‪+234 812 250 8153‬', '+234 812 250 8153')).toBe(true);
    expect(headerMatches('+2348122508153', '+234 812 250 8153')).toBe(true);
  });

  it('still tells different people apart', () => {
    expect(headerMatches('Ma Glo', 'Mum')).toBe(false);
    expect(headerMatches('+234 812 250 8154', '+234 812 250 8153')).toBe(false);
    expect(sameChat('Kidbro 2', 'Kidbro')).toBe(false);
    expect(headerMatches('🤑', 'Joy')).toBe(false);
  });
});
