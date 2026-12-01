import type { LobeDefaultAiModelListItem } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { resolveModelMediaCapabilities } from './resolveModelMediaCapabilities';

const card = (
  id: string,
  providerId: string,
  abilities: Record<string, boolean>,
): LobeDefaultAiModelListItem => ({ abilities, id, providerId, type: 'chat' });

const tellhowVision = card('deepseek-flash-latest', 'tellhow', { vision: true });

describe('resolveModelMediaCapabilities', () => {
  it('reports vision for a tellhow model whose card declares it', () => {
    expect(
      resolveModelMediaCapabilities({
        builtinModels: [tellhowVision],
        model: 'deepseek-flash-latest',
        provider: 'tellhow',
      })?.vision,
    ).toBe(true);
  });

  /**
   * Regression: the tellhow catalog is runtime data and used not to be part of
   * the server model bank, so this lookup missed, `isCanUseVision` read
   * `undefined` and the context builder replaced every image with
   * `[image omitted: native vision is not supported]`.
   */
  it('misses when the catalog model is absent from the bank', () => {
    expect(
      resolveModelMediaCapabilities({
        builtinModels: [],
        model: 'deepseek-flash-latest',
        provider: 'tellhow',
      }),
    ).toBeUndefined();
  });

  it('lets a nonempty user abilities row replace the card', () => {
    expect(
      resolveModelMediaCapabilities({
        builtinModels: [tellhowVision],
        model: 'deepseek-flash-latest',
        provider: 'tellhow',
        userAbilities: { functionCall: true, vision: false },
      }),
    ).toEqual({ audio: false, video: false, vision: false });
  });

  it('falls back to a card with the same id under another provider', () => {
    expect(
      resolveModelMediaCapabilities({
        builtinModels: [card('deepseek-flash-latest', 'deepseek', { vision: true })],
        model: 'deepseek-flash-latest',
        provider: 'tellhow',
      })?.vision,
    ).toBe(true);
  });
});
