import { type EnabledAiModel, ModelProvider } from 'model-bank';
import { afterEach, describe, expect, it } from 'vitest';

import { useAiInfraStore } from '@/store/aiInfra';

import {
  getRuntimeModelKnowledgeCutoff,
  isCanUseAudio,
  isCanUseInlineVisuals,
  isCanUseVideo,
  isCanUseVision,
} from './helper';

describe('chat helper', () => {
  afterEach(() => {
    useAiInfraStore.setState({ enabledAiModels: [] });
  });

  it('should resolve LobeHub routed model abilities by model id fallback', () => {
    useAiInfraStore.setState({
      enabledAiModels: [
        {
          abilities: { audio: true, video: true, vision: true },
          id: 'gemini-3.1-flash-lite-preview',
          providerId: ModelProvider.Google,
          type: 'chat',
        } as EnabledAiModel,
      ],
    });

    expect(isCanUseVision('gemini-3.1-flash-lite-preview', ModelProvider.LobeHub)).toBe(true);
    expect(isCanUseVideo('gemini-3.1-flash-lite-preview', ModelProvider.LobeHub)).toBe(true);
    expect(isCanUseAudio('gemini-3.1-flash-lite-preview', ModelProvider.LobeHub)).toBe(true);
  });

  it('opens inline visuals for an evaluated model, unless its card opts out', () => {
    useAiInfraStore.setState({
      enabledAiModels: [
        { abilities: {}, id: 'gemini-3.8-flash', providerId: ModelProvider.LobeHub, type: 'chat' },
        {
          abilities: { inlineVisuals: false },
          id: 'gemini-3.8-flash',
          providerId: 'proxy',
          type: 'chat',
        },
        {
          abilities: { inlineVisuals: true },
          id: 'custom-model',
          providerId: 'self-hosted',
          type: 'chat',
        },
        { abilities: { functionCall: true }, id: 'plain', providerId: 'anthropic', type: 'chat' },
      ] as any,
    });

    expect(isCanUseInlineVisuals('gemini-3.8-flash', ModelProvider.LobeHub)).toBe(true);
    expect(isCanUseInlineVisuals('gemini-3.8-flash', 'proxy')).toBe(false);
    expect(isCanUseInlineVisuals('custom-model', 'self-hosted')).toBe(true);
    expect(isCanUseInlineVisuals('plain', 'anthropic')).toBe(false);
    expect(isCanUseInlineVisuals('missing', 'anthropic')).toBe(false);
  });

  it('should not fallback across non-LobeHub providers', () => {
    useAiInfraStore.setState({
      enabledAiModels: [
        {
          abilities: { audio: true, video: true, vision: true },
          id: 'gemini-3.1-flash-lite-preview',
          providerId: ModelProvider.Google,
          type: 'chat',
        } as EnabledAiModel,
      ],
    });

    expect(isCanUseVision('gemini-3.1-flash-lite-preview', ModelProvider.OpenAI)).toBe(false);
    expect(isCanUseVideo('gemini-3.1-flash-lite-preview', ModelProvider.OpenAI)).toBe(false);
    expect(isCanUseAudio('gemini-3.1-flash-lite-preview', ModelProvider.OpenAI)).toBe(false);
  });

  it('should resolve exact model knowledge cutoff', () => {
    useAiInfraStore.setState({
      enabledAiModels: [
        {
          id: 'gpt-4o',
          knowledgeCutoff: '2023-10',
          providerId: ModelProvider.OpenAI,
          type: 'chat',
        } as EnabledAiModel,
      ],
    });

    expect(getRuntimeModelKnowledgeCutoff('gpt-4o', ModelProvider.OpenAI)).toBe('2023-10');
  });

  it('should resolve LobeHub routed model knowledge cutoff by model id fallback', () => {
    useAiInfraStore.setState({
      enabledAiModels: [
        {
          id: 'gemini-3.1-flash-lite-preview',
          knowledgeCutoff: '2025-01',
          providerId: ModelProvider.Google,
          type: 'chat',
        } as EnabledAiModel,
      ],
    });

    expect(
      getRuntimeModelKnowledgeCutoff('gemini-3.1-flash-lite-preview', ModelProvider.LobeHub),
    ).toBe('2025-01');
  });

  it('should not fallback model knowledge cutoff across non-LobeHub providers', () => {
    useAiInfraStore.setState({
      enabledAiModels: [
        {
          id: 'gemini-3.1-flash-lite-preview',
          knowledgeCutoff: '2025-01',
          providerId: ModelProvider.Google,
          type: 'chat',
        } as EnabledAiModel,
      ],
    });

    expect(
      getRuntimeModelKnowledgeCutoff('gemini-3.1-flash-lite-preview', ModelProvider.OpenAI),
    ).toBeUndefined();
  });
});
