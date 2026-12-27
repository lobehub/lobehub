import { AGENT_PERSONA_TRAIT_COUNT, AGENT_PERSONA_TRAIT_LENGTH } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { addPersonaTraits, splitPersonaTraits } from './personaTraits';

describe('addPersonaTraits', () => {
  it('drops blanks and repeats', () => {
    expect(addPersonaTraits(['毒舌'], [' 话痨 ', '毒舌', ' '])).toEqual(['毒舌', '话痨']);
  });

  it('keeps the earlier ones when there is no room for more', () => {
    const many = Array.from({ length: AGENT_PERSONA_TRAIT_COUNT + 2 }, (_, i) => `t${i}`);

    expect(addPersonaTraits(['mine'], many)).toEqual([
      'mine',
      ...many.slice(0, AGENT_PERSONA_TRAIT_COUNT - 1),
    ]);
  });

  it('shortens a long one', () => {
    expect(addPersonaTraits([], ['长'.repeat(50)])).toEqual([
      '长'.repeat(AGENT_PERSONA_TRAIT_LENGTH),
    ]);
  });
});

it('splits a pasted list but not a label of several words', () => {
  expect(addPersonaTraits([], splitPersonaTraits('毒舌、话痨，night owl,'))).toEqual([
    '毒舌',
    '话痨',
    'night owl',
  ]);
});
