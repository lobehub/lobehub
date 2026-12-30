import { describe, expect, it } from 'vitest';

import { toImageSceneModerationKey } from './imageSceneModerationKey';

describe('toImageSceneModerationKey', () => {
  it('replaces the prompt-only moderation copy with the image-page guidance', () => {
    expect(toImageSceneModerationKey('response.ProviderContentModeration')).toBe(
      'response.ProviderImageContentModeration',
    );
  });

  it('keeps every other key', () => {
    expect(toImageSceneModerationKey('response.ProviderImageContentModerationWarning')).toBe(
      'response.ProviderImageContentModerationWarning',
    );
  });
});
