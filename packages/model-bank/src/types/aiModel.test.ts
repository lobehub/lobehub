import { describe, expect, it } from 'vitest';

import {
  AiModelChatConfigWriteSchema,
  AiModelReasoningConfigSchema,
  AiModelReasoningConfigWriteSchema,
  AiModelSettingsWriteSchema,
  CreateAiModelSchema,
  translateLegacyModelSettings,
  UpdateAiModelSchema,
} from './aiModel';

describe('AI model mutation schemas', () => {
  it.each(['5m', '1h'])(
    'keeps a %s prompt cache duration through model writes',
    (contextCachingTTL) => {
      const settings = { contextCachingTTL };
      const created = CreateAiModelSchema.parse({
        id: 'claude-sonnet-4-6',
        providerId: 'anthropic',
        settings,
      });
      expect(created.settings).toEqual(settings);
      expect(UpdateAiModelSchema.parse({ settings }).settings).toEqual(settings);
      expect(
        translateLegacyModelSettings(AiModelSettingsWriteSchema.parse(settings), {
          cardDeclaresEffort: true,
        }),
      ).toEqual(settings);
    },
  );

  it.each(['auto', '30m', null])('rejects a non-duration setting of %s', (contextCachingTTL) => {
    expect(AiModelSettingsWriteSchema.safeParse({ contextCachingTTL }).success).toBe(false);
  });

  it('retains a boolean cache-only edit marker on updates', () => {
    expect(UpdateAiModelSchema.parse({ cacheDurationOnly: true })).toEqual({
      cacheDurationOnly: true,
    });
    expect(UpdateAiModelSchema.safeParse({ cacheDurationOnly: 'yes' }).success).toBe(false);
  });

  it('only accepts a nonempty list of editable settings', () => {
    for (const editedSettings of [[], ['searchImpl'], ['contextCachingTTL', 'unknown']]) {
      expect(UpdateAiModelSchema.safeParse({ editedSettings, settings: {} }).success).toBe(false);
    }
    expect(
      UpdateAiModelSchema.parse({ editedSettings: ['contextCachingTTL'], settings: {} }),
    ).toEqual({
      editedSettings: ['contextCachingTTL'],
      settings: {},
    });
  });

  it('strips deployment-owned compatibility metadata from user mutations', () => {
    const agentCompatibility = {
      serverDefaultHeterogeneousProfiles: ['kimi-code/anthropic-v1'],
    };

    expect(
      CreateAiModelSchema.parse({
        agentCompatibility,
        id: 'custom-model',
        providerId: 'custom-provider',
      }),
    ).toEqual({ id: 'custom-model', providerId: 'custom-provider' });

    expect(UpdateAiModelSchema.parse({ agentCompatibility })).toEqual({});
  });
});

describe('AiModelReasoningConfigSchema', () => {
  it('keeps a known effort level and rejects an unknown one', () => {
    const config = { reasoningEffort: 'minimal', reasoningMode: 'pro' };
    expect(AiModelReasoningConfigSchema.parse(config)).toEqual(config);
    expect(AiModelReasoningConfigSchema.safeParse({ reasoningEffort: 'ultra' }).success).toBe(
      false,
    );
  });
});

describe('released-client write schemas', () => {
  it('keeps the legacy effort keys for the write path to translate', () => {
    expect(AiModelReasoningConfigWriteSchema.parse({ gpt5_6ReasoningEffort: 'max' })).toEqual({
      gpt5_6ReasoningEffort: 'max',
    });
    expect(AiModelReasoningConfigWriteSchema.safeParse({ reasoningEffort: 'ultra' }).success).toBe(
      false,
    );
  });

  it('accepts preserveThinking on a model write next to the reasoning picks', () => {
    const value = {
      dropMismatchedThinking: false,
      gpt5_6ReasoningEffort: 'max',
      preserveThinking: false,
    };
    expect(AiModelChatConfigWriteSchema.parse(value)).toEqual(value);
    // A topic pin shares the reasoning schema and must not carry it.
    expect(AiModelReasoningConfigWriteSchema.parse(value)).toEqual({
      gpt5_6ReasoningEffort: 'max',
    });
  });

  it('accepts legacy effort extend params and moves them to settings.reasoningEffort', () => {
    const settings = AiModelSettingsWriteSchema.parse({
      extendParams: ['gpt5ReasoningEffort', 'textVerbosity'],
    });
    expect(translateLegacyModelSettings(settings, { cardDeclaresEffort: false })).toEqual({
      extendParams: ['textVerbosity'],
      reasoningEffort: { levels: ['minimal', 'low', 'medium', 'high'] },
    });
    expect(translateLegacyModelSettings(settings, { cardDeclaresEffort: true })).toEqual({
      extendParams: ['textVerbosity'],
    });
  });

  it('still rejects unknown extend params', () => {
    expect(AiModelSettingsWriteSchema.safeParse({ extendParams: ['nope'] }).success).toBe(false);
  });
});
