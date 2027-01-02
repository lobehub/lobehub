import { describe, expect, it } from 'vitest';

import teapotrouterModels from './teapotrouter';

const GPT_IDS = [
  'gpt-6.3-astra',
  'gpt-6.2-sol',
  'gpt-6.2-astra',
  'gpt-6.1-sol',
  'gpt-6.1-terra',
  'gpt-6-astra',
];

describe('Teapot Router bundled catalog', () => {
  it('bundles the 13 models Teapot Router publishes, each once', () => {
    const ids = teapotrouterModels.map((model) => model.id);

    expect(ids).toHaveLength(13);
    expect(new Set(ids).size).toBe(13);
    expect(ids.filter((id) => id.startsWith('claude-'))).toHaveLength(7);
    expect(ids.filter((id) => id.startsWith('gpt-'))).toEqual(GPT_IDS);
  });

  it('prices every chat model per million tokens with an input and an output rate', () => {
    for (const model of teapotrouterModels) {
      expect(model.type).toBe('chat');
      expect(model.enabled).toBe(true);

      const units = model.pricing?.units ?? [];
      const names = units.map((unit) => unit.name);

      expect(names).toContain('textInput');
      expect(names).toContain('textOutput');
      expect(units.every((unit) => unit.unit === 'millionTokens')).toBe(true);
    }
  });

  it('keeps Claude prices flat and bills GPT models at a higher rate past 272,000 tokens', () => {
    for (const model of teapotrouterModels) {
      const units = model.pricing?.units ?? [];
      const isGPT = model.id.startsWith('gpt-');

      for (const unit of units) {
        if (!isGPT) {
          expect(unit.strategy).toBe('fixed');
          continue;
        }

        if (unit.strategy !== 'tiered') throw new Error(`${model.id} ${unit.name} is not tiered`);
        const [standard, longContext] = unit.tiers;

        expect(standard.upTo).toBe(272_000);
        expect(longContext.upTo).toBe('infinity');
        expect(longContext.rate).toBeGreaterThan(standard.rate);
      }
    }
  });

  it('declares reasoning effort for the GPT models only, without a default', () => {
    for (const model of teapotrouterModels) {
      const effort = model.settings?.reasoningEffort;

      if (GPT_IDS.includes(model.id)) {
        expect(model.abilities?.reasoning).toBe(true);
        expect(effort?.levels).toEqual(
          model.id === 'gpt-6.1-terra'
            ? ['none', 'low', 'medium', 'high', 'xhigh']
            : ['low', 'medium', 'high', 'xhigh'],
        );
        expect(effort?.default).toBeUndefined();
      } else {
        expect(model.abilities?.reasoning).toBeUndefined();
        expect(effort).toBeUndefined();
      }
    }
  });
});
