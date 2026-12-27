import { AGENT_PERSONA_TRAIT_COUNT, AGENT_PERSONA_TRAIT_LENGTH } from '@lobechat/types';

/** Adds labels to a list: no blanks, no repeats, and no more or longer than the card has room for. */
export const addPersonaTraits = (current: string[], added: string[]): string[] =>
  [
    ...new Set(
      [...current, ...added]
        .map((trait) => [...trait.trim()].slice(0, AGENT_PERSONA_TRAIT_LENGTH).join('').trim())
        .filter(Boolean),
    ),
  ].slice(0, AGENT_PERSONA_TRAIT_COUNT);

/** `毒舌、话痨` typed or pasted at once is two labels; a space may be part of one. */
export const splitPersonaTraits = (text: string): string[] => text.split(/[,，、;；\n]/);
