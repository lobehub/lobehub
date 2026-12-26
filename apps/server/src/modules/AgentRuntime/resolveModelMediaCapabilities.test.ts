import type { LobeDefaultAiModelListItem } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { resolveModelMediaCapabilities } from './resolveModelMediaCapabilities';

const card = (id: string, providerId: string, vision?: boolean): LobeDefaultAiModelListItem =>
  ({
    abilities: { vision },
    id,
    providerId,
    type: 'chat',
  }) as LobeDefaultAiModelListItem;

describe('resolveModelMediaCapabilities', () => {
  it('keeps vision declared on the env model list when the bank and the user row do not have it', () => {
    // NEWAPI_MODEL_LIST=+SkyTien-flash=SkyTien Flash<524288:fc:reasoning:vision>
    // with no ai_models row. The settings card reads that list; the run must too.
    const abilities = resolveModelMediaCapabilities({
      builtinModels: [card('gpt-4o', 'openai', true)],
      model: 'SkyTien-flash',
      provider: 'newapi',
      serverModels: [
        {
          abilities: { functionCall: true, reasoning: true, vision: true },
          id: 'SkyTien-flash',
        },
      ],
    });

    expect(abilities?.vision).toBe(true);
    expect(abilities?.audio).not.toBe(true);
    expect(abilities?.video).not.toBe(true);
  });

  it('lets an env tag add vision to a bundled model whose card does not have it', () => {
    const abilities = resolveModelMediaCapabilities({
      builtinModels: [card('custom-known', 'newapi', false)],
      model: 'custom-known',
      provider: 'newapi',
      serverModels: [{ abilities: { vision: true }, id: 'custom-known' }],
    });

    expect(abilities?.vision).toBe(true);
  });

  it('keeps a saved user abilities object ahead of the env list, including an explicit false', () => {
    const abilities = resolveModelMediaCapabilities({
      builtinModels: [],
      model: 'SkyTien-flash',
      provider: 'newapi',
      serverModels: [{ abilities: { vision: true }, id: 'SkyTien-flash' }],
      userAbilities: { vision: false },
    });

    expect(abilities).toEqual({ audio: false, video: false, vision: false });
  });

  it('still reads a bundled card when the env list does not name the model', () => {
    const abilities = resolveModelMediaCapabilities({
      builtinModels: [card('gpt-4o', 'openai', true)],
      model: 'gpt-4o',
      provider: 'openai',
      serverModels: [{ abilities: { vision: false }, id: 'other' }],
    });

    expect(abilities?.vision).toBe(true);
  });
});
