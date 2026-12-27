import { describe, expect, it } from 'vitest';

import {
  isDropMismatchedThinkingConfigurable,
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
    ['anthropic', 'claude-sonnet-4-5'],
    ['bedrock', 'global.anthropic.claude-opus-5-6'],
    ['my-relay', 'aws-claude-opus-5'],
  ])('offers the choice on Claude (%s / %s)', (provider, model) => {
    expect(configurable(provider, model)).toBe(true);
  });
});

describe('isDropMismatchedThinkingConfigurable', () => {
  const canDrop = (provider: string, model: string, reasoning = true) =>
    isDropMismatchedThinkingConfigurable({ model, provider, reasoning });

  it.each([
    'claude-opus-5-6',
    'claude-sonnet-5-5',
    'claude-haiku-5-5-20260901',
    'claude-fable-5-1',
    'claude-mythos-5-2',
    'global.anthropic.claude-opus-5-6',
    'anthropic/claude-opus-5.6',
    'aws-claude-opus-5-5',
  ])('is offered on %s', (model) => {
    expect(canDrop('my-relay', model)).toBe(true);
    expect(canDrop('my-relay', model, false)).toBe(false);
  });

  it.each(['claude-opus-5', 'claude-sonnet-4-5', 'claude-fable-5', 'gpt-6.3-astra', 'glm-5.5'])(
    'is not offered on %s',
    (model) => expect(canDrop('my-relay', model)).toBe(false),
  );

  it('follows the card on the branding provider', () => {
    expect(canDrop('lobehub', 'claude-opus-5-6')).toBe(false);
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
