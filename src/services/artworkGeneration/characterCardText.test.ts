import { describe, expect, it } from 'vitest';

import { isCharacterTextIncomplete, toCharacterCardText } from './characterCardText';

const notes = [
  { description: 'Picks one flaw first.', title: 'Argues' },
  { description: 'Full of labels.', title: 'Notebook' },
];

describe('toCharacterCardText', () => {
  it('keeps what the card can show', () => {
    expect(
      toCharacterCardText({
        catchphrase: '“你先别信，我给你找个反例。”',
        gender: 'unknown',
        mbti: 'ENTP',
        notes: [...notes, { description: ' ', title: 'Empty' }, ...notes, ...notes],
        zodiac: 'ophiuchus',
      }),
    ).toEqual({
      catchphrase: '你先别信，我给你找个反例。',
      characterNotes: [...notes, ...notes],
      gender: undefined,
      mbti: 'ENTP',
      zodiac: undefined,
    });
  });

  it.each([null, {}, { catchphrase: 'Hi', notes: [] }, { catchphrase: ' ', notes }])(
    'fails on an empty answer: %j',
    (result) => {
      expect(() => toCharacterCardText(result)).toThrow();
    },
  );
});

describe('isCharacterTextIncomplete', () => {
  const complete = {
    catchphrase: 'Hi',
    characterNotes: notes,
    mbti: 'ENTP',
    zodiac: 'gemini',
  } as const;

  it('does not ask for a gender, which the model often cannot tell', () => {
    expect(isCharacterTextIncomplete({ ...complete })).toBe(false);
  });

  it.each(['catchphrase', 'characterNotes', 'mbti', 'zodiac'] as const)('needs %s', (key) => {
    expect(isCharacterTextIncomplete({ ...complete, [key]: undefined })).toBe(true);
  });
});
