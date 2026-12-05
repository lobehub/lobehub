import { describe, expect, it } from 'vitest';

import { getProviderKeyPage } from './index';

describe('getProviderKeyPage', () => {
  it('prefers the API key page', () => {
    expect(getProviderKeyPage('openai')).toEqual({
      type: 'apiKey',
      url: 'https://platform.openai.com/api-keys?utm_source=lobehub',
    });
  });

  it('falls back to the website when the card has no API key page', () => {
    expect(getProviderKeyPage('deepseek')).toEqual({
      type: 'website',
      url: 'https://deepseek.com',
    });
  });

  it('has nothing for custom or missing providers', () => {
    expect(getProviderKeyPage('my-custom-provider')).toBeUndefined();
    expect(getProviderKeyPage()).toBeUndefined();
  });
});
