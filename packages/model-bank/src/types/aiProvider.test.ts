import { describe, expect, it } from 'vitest';

import {
  AiProviderBaseURLSchema,
  CreateAiProviderSchema,
  trimAiProviderAddresses,
  UpdateAiProviderConfigSchema,
} from './aiProvider';

const invalidBaseURL = 'https://api.example.com /v1/chat/completions';

describe('AiProviderBaseURLSchema', () => {
  it('accepts HTTP endpoints', () => {
    expect(AiProviderBaseURLSchema.safeParse('https://api.example.com/v1').success).toBe(true);
    expect(AiProviderBaseURLSchema.safeParse('http://localhost:11434').success).toBe(true);
  });

  it('rejects malformed and non-HTTP endpoints', () => {
    expect(AiProviderBaseURLSchema.safeParse(invalidBaseURL).success).toBe(false);
    expect(AiProviderBaseURLSchema.safeParse('ftp://api.example.com/v1').success).toBe(false);
    expect(AiProviderBaseURLSchema.safeParse('https:///api.example.com').success).toBe(false);
  });

  it.each([' ', '\n', '\t', '\u00A0', '\u3000'])('parses to the address without %j', (space) => {
    expect(AiProviderBaseURLSchema.parse(`${space}https://api.example.com/v1${space}`)).toBe(
      'https://api.example.com/v1',
    );
  });
});

describe('AI provider input schemas', () => {
  it('rejects an invalid baseURL when creating a provider', () => {
    const result = CreateAiProviderSchema.safeParse({
      id: 'custom-provider',
      keyVaults: { baseURL: invalidBaseURL },
      name: 'Custom Provider',
      source: 'custom',
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(['keyVaults', 'baseURL']);
  });

  it('rejects an invalid baseURL when updating provider config', () => {
    const result = UpdateAiProviderConfigSchema.safeParse({
      keyVaults: { baseURL: invalidBaseURL },
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(['keyVaults', 'baseURL']);
  });

  it('accepts null vault values as cleared fields', () => {
    expect(
      UpdateAiProviderConfigSchema.safeParse({
        keyVaults: { apiKey: null, baseURL: null },
      }).success,
    ).toBe(true);
  });

  it('keeps empty endpoints and nested custom headers compatible', () => {
    expect(
      UpdateAiProviderConfigSchema.safeParse({
        keyVaults: { baseURL: '', customHeaders: { 'X-Custom': 'value' } },
      }).success,
    ).toBe(true);
  });
});

describe('trimAiProviderAddresses', () => {
  it('changes the text of address fields only', () => {
    const keyVaults = {
      apiKey: ' key ',
      baseURL: '\n https://api.example.com/v1\t',
      baseURLOrAccountID: null,
      customHeaders: { endpoint: ' header ' },
      endpoint: undefined,
    };

    expect(trimAiProviderAddresses(keyVaults)).toEqual({
      ...keyVaults,
      baseURL: 'https://api.example.com/v1',
    });
  });

  it('keeps white space alone, which is refused as an address, unlike an empty one', () => {
    expect(trimAiProviderAddresses({ baseURL: ' \t', endpoint: '' })).toEqual({
      baseURL: ' \t',
      endpoint: '',
    });
  });
});
