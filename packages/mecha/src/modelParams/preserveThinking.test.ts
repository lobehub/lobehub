import { describe, expect, it } from 'vitest';

import {
  isPreserveThinkingAlwaysOn,
  isPreserveThinkingConfigurable,
  resolvePreserveThinkingSetting,
} from './preserveThinking';

const configurable = (
  provider: string,
  model: string,
  facts: { extendParams?: string[]; reasoning?: boolean } = { reasoning: true },
) => isPreserveThinkingConfigurable({ model, provider, ...facts });

describe('isPreserveThinkingConfigurable', () => {
  it.each([
    ['openai', 'gpt-6.3-astra'],
    ['zhipu', 'glm-5.4'],
    ['my-relay', 'my-own-model'],
  ])('offers the choice on any thinking model (%s / %s)', (provider, model) => {
    expect(configurable(provider, model)).toBe(true);
    expect(configurable(provider, model, { reasoning: false })).toBe(false);
    expect(configurable(provider, model, {})).toBe(false);
  });

  it('keeps the choice on a row that declared it as an extend param', () => {
    expect(configurable('my-relay', 'old', { extendParams: ['preserveThinking'] })).toBe(true);
  });

  it('follows the card alone on the branding provider', () => {
    expect(configurable('lobehub', 'gpt-6.3-astra')).toBe(false);
    expect(
      configurable('lobehub', 'gpt-6.3-astra', {
        extendParams: ['preserveThinking'],
        reasoning: true,
      }),
    ).toBe(true);
  });

  it.each([
    ['moonshot', 'kimi-k3'],
    ['meta', 'muse-wonder-1.0'],
  ])('offers no choice where the reasoning is always sent (%s / %s)', (provider, model) => {
    expect(isPreserveThinkingAlwaysOn(model, provider)).toBe(true);
    expect(configurable(provider, model)).toBe(false);
  });

  it('offers no choice on DeepSeek models that need their reasoning', () => {
    expect(configurable('deepseek', 'deepseek-v4-pro')).toBe(false);
  });

  it.each([
    ['anthropic', 'claude-opus-5-6'],
    ['bedrock', 'global.anthropic.claude-opus-5-6'],
    ['openrouter', 'anthropic/claude-opus-5.6'],
    ['my-relay', 'aws-claude-opus-5'],
  ])('does not offer it on Claude yet (%s / %s)', (provider, model) => {
    expect(configurable(provider, model)).toBe(false);
  });
});

describe('resolvePreserveThinkingSetting', () => {
  it.each([
    ['openai', 'gpt-6.3-astra', true],
    ['my-relay', 'my-thinking-model', true],
    ['lobehub', 'gpt-6.3-astra', undefined],
    ['anthropic', 'claude-opus-5-6', undefined],
    ['my-relay', 'aws-claude-opus-5', undefined],
  ])('resolves an unset choice on %s / %s to %s', (provider, model, expected) => {
    expect(resolvePreserveThinkingSetting(undefined, { model, provider })).toBe(expected);
    expect(resolvePreserveThinkingSetting(true, { model, provider })).toBe(true);
    expect(resolvePreserveThinkingSetting(false, { model, provider })).toBe(false);
  });
});
