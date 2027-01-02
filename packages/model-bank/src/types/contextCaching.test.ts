import { describe, expect, it } from 'vitest';

import { supportsBedrockOneHourCache } from './contextCaching';

describe('supportsBedrockOneHourCache', () => {
  it.each([
    'anthropic.claude-opus-4-6-v1',
    'global.anthropic.claude-sonnet-4-5-20250929-v1:0',
    'global.anthropic.claude-opus-5-6',
    'us.anthropic.claude-sonnet-5-5',
    'eu.anthropic.claude-opus-4-5-20251101-v1:0',
    'in.anthropic.claude-haiku-4-5-20251001-v1:0',
    'ca.anthropic.claude-haiku-5-5',
    'au.anthropic.claude-sonnet-4-6',
    'jp.anthropic.claude-sonnet-4-6',
  ])('recognizes the supported model or inference profile %s', (model) => {
    expect(supportsBedrockOneHourCache(model)).toBe(true);
  });

  it.each([
    'us.anthropic.claude-sonnet-4-20250514-v1:0',
    'us.anthropic.claude-3-7-sonnet-20250219-v1:0',
    'anthropic.claude-opus-4-6',
    'anthropic.claude-sonnet-4-6-preview',
    'proxy.anthropic.claude-sonnet-4-6',
    'anthropic/claude-sonnet-4-6',
    'claude-sonnet-4-6',
    'amazon.titan-text-lite-v1',
  ])('rejects the unconfirmed model %s', (model) => {
    expect(supportsBedrockOneHourCache(model)).toBe(false);
  });
});
