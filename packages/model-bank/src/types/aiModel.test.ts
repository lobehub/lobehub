import { describe, expect, it } from 'vitest';

import {
  AiModelChatConfigWriteSchema,
  AiModelReasoningConfigSchema,
  AiModelReasoningConfigWriteSchema,
  AiModelSettingsWriteSchema,
  CompressionThresholdRatioSchema,
  CreateAiModelSchema,
  translateLegacyModelSettings,
  UpdateAiModelSchema,
} from './aiModel';

describe('AI model mutation schemas', () => {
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

  it('strips the catalog-owned compression ratio from user mutations', () => {
    expect(
      CreateAiModelSchema.parse({
        compressionThresholdRatio: 0.9,
        id: 'custom-model',
        providerId: 'custom-provider',
      }),
    ).toEqual({ id: 'custom-model', providerId: 'custom-provider' });

    expect(UpdateAiModelSchema.parse({ compressionThresholdRatio: 0.9 })).toEqual({});
  });
});

describe('CompressionThresholdRatioSchema', () => {
  it('accepts a share of the window in (0, 1]', () => {
    expect(CompressionThresholdRatioSchema.parse(0.75)).toBe(0.75);
    expect(CompressionThresholdRatioSchema.parse(1)).toBe(1);
  });

  it.each([0, -0.1, 1.2])('rejects %s', (ratio) => {
    expect(CompressionThresholdRatioSchema.safeParse(ratio).success).toBe(false);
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
