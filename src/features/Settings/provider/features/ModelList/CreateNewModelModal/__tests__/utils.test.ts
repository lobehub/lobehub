import { describe, expect, it } from 'vitest';

import {
  buildTTSVoiceOptions,
  canConfigureContextCachingTTL,
  CUSTOM_MODEL_TYPES,
  hasDuplicateModelId,
  setReasoningEffortControlsThinking,
  updateReasoningEffortLevels,
} from '../utils';

describe('CUSTOM_MODEL_TYPES', () => {
  it('should not offer image or video, which require a parameters schema', () => {
    expect(CUSTOM_MODEL_TYPES).not.toContain('image');
    expect(CUSTOM_MODEL_TYPES).not.toContain('video');
  });

  it('should keep the other generation types selectable', () => {
    expect(CUSTOM_MODEL_TYPES).toContain('text2music');
  });
});

describe('hasDuplicateModelId', () => {
  it('should detect an existing model id', () => {
    expect(hasDuplicateModelId('claude-opus-4-8', ['claude-opus-4-8'])).toBe(true);
  });

  it('should ignore empty model ids', () => {
    expect(hasDuplicateModelId('   ', ['claude-opus-4-8'])).toBe(false);
  });

  it('should allow a different model id', () => {
    expect(hasDuplicateModelId('claude-sonnet-4-6', ['claude-opus-4-8'])).toBe(false);
  });
});

describe('canConfigureContextCachingTTL', () => {
  it.each([
    ['anthropic', 'claude-opus-5-6'],
    ['anthropic', 'claude-sonnet-4-6', 'https://api.anthropic.com'],
    ['anthropic', 'claude-haiku-4-5-20251001', 'https://api.anthropic.com/v1/messages'],
    ['bedrock', 'global.anthropic.claude-sonnet-4-5-20250929-v1:0'],
    ['bedrock', 'global.anthropic.claude-sonnet-4-6'],
  ])('offers the duration for %s/%s', (provider, model, baseURL?: string) => {
    expect(canConfigureContextCachingTTL(provider, model, 'chat', baseURL)).toBe(true);
    expect(canConfigureContextCachingTTL(provider, model, 'embedding', baseURL)).toBe(false);
  });

  it.each([
    ['anthropic', 'claude-sonnet-4-6', 'https://api.anthropic.com.example/v1'],
    ['anthropic', 'anthropic/claude-sonnet-4-6'],
    ['anthropic', 'claude-2'],
    ['anthropic', 'other'],
    ['bedrock', 'us.anthropic.claude-sonnet-4-20250514-v1:0'],
    ['bedrock', 'amazon.titan-text-lite-v1'],
    ['openrouter', 'anthropic/claude-sonnet-4-6'],
    ['custom', 'claude-sonnet-4-6'],
    [undefined, 'claude-sonnet-4-6'],
    ['anthropic', undefined],
  ])('hides the duration for %s/%s', (provider, model, baseURL?: string) => {
    expect(canConfigureContextCachingTTL(provider, model, 'chat', baseURL)).toBe(false);
  });
});

describe('buildTTSVoiceOptions', () => {
  it('labels each catalog voice with its style and submits the voice id', () => {
    expect(
      buildTTSVoiceOptions([
        {
          description: 'Firm',
          displayName: 'Kore',
          gender: 'female',
          id: 'Kore',
          language: 'multilingual',
        },
        { displayName: 'Roger', gender: 'male', id: 'CwhRBWXzGAHq8TQ4Fs17', language: 'en-US' },
      ]),
    ).toEqual([
      { label: 'Kore · Firm', value: 'Kore' },
      { label: 'Roger', value: 'CwhRBWXzGAHq8TQ4Fs17' },
    ]);
  });

  it('returns no options for a model without a catalog, so the free voice id input is shown', () => {
    expect(buildTTSVoiceOptions(undefined)).toEqual([]);
  });
});

describe('updateReasoningEffortLevels', () => {
  it('removes the control when every level is cleared', () => {
    expect(updateReasoningEffortLevels({ default: 'high', levels: ['high'] }, [])).toBeUndefined();
  });

  it('keeps the chosen default and the thinking flag while the default is still offered', () => {
    expect(
      updateReasoningEffortLevels(
        { controlsThinking: true, default: 'high', levels: ['none', 'high'] },
        ['max', 'none', 'high'],
      ),
    ).toEqual({ controlsThinking: true, default: 'high', levels: ['none', 'high', 'max'] });
  });

  it('clears the default when it is unchecked, so it resolves at runtime', () => {
    expect(
      updateReasoningEffortLevels({ default: 'max', levels: ['low', 'high', 'max'] }, [
        'low',
        'medium',
        'high',
      ]),
    ).toEqual({ levels: ['low', 'medium', 'high'] });
  });
});

describe('setReasoningEffortControlsThinking', () => {
  const spec = { default: 'high' as const, levels: ['none' as const, 'high' as const] };

  it('lets a custom model couple its effort with thinking', () => {
    expect(setReasoningEffortControlsThinking(spec, true)).toEqual({
      ...spec,
      controlsThinking: true,
    });
  });

  it('drops the flag when unchecked', () => {
    expect(setReasoningEffortControlsThinking({ ...spec, controlsThinking: true }, false)).toEqual(
      spec,
    );
  });
});
