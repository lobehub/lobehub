import { describe, expect, it } from 'vitest';

import { buildCharacterSheetPrompt, CHARACTER_SHEET_PAPER_COLOR } from './characterSheet';

const profile = {
  characterNotes: [
    { description: 'Eats one after winning <every> argument.', title: 'Persimmon' },
    { description: '', title: '' },
  ],
  gender: 'female' as const,
};

describe('buildCharacterSheetPrompt', () => {
  it('draws the notes on the card paper', () => {
    const prompt = buildCharacterSheetPrompt({ name: '苏芒', profile, title: '竞品情报' });

    expect(prompt).toContain('<agent name="苏芒" role="竞品情报" gender="female">');
    expect(prompt).toContain(
      '<notes>Persimmon: Eats one after winning &lt;every&gt; argument.</notes>',
    );
    expect(prompt).toContain(CHARACTER_SHEET_PAPER_COLOR);
  });

  it('follows the existing character instead of the style in words', () => {
    const prompt = buildCharacterSheetPrompt({
      profile,
      referenceImageUrl: 'https://example.com/avatar.png',
      styleDirection: 'Render it as pixel art.',
    });

    expect(prompt).toContain('The attached image is this character.');
    expect(prompt).not.toContain('pixel art');
  });

  it('designs a new character in the chosen style when there is none', () => {
    const prompt = buildCharacterSheetPrompt({
      styleDirection: 'Render it as pixel art.',
      styleReferenceImageUrls: ['https://example.com/style.png'],
    });

    expect(prompt).toContain('Design one likeable character');
    expect(prompt).toContain('Render it as pixel art.');
    expect(prompt).toContain('only for their medium');
  });
});
