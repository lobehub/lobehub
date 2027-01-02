// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import type { CloneVoiceResponse } from '../types';
import { ModelRuntime, type ModelRuntimeHooks } from './ModelRuntime';

vi.mock('../providers/lobehub', () => ({
  LobeHubAI: class LobeHubAI {},
}));

const createMockRuntime = (hooks?: ModelRuntimeHooks) => {
  const mockRuntimeAI = { cloneVoice: vi.fn() } as any;
  return { mockRuntimeAI, runtime: new ModelRuntime(mockRuntimeAI, hooks) };
};

const clonePayload = {
  audio: new Uint8Array([1, 2, 3, 4]),
  fileName: 'sample.mp3',
  mimeType: 'audio/mpeg',
  model: 'speech-2.8-turbo',
  name: 'Character Voice',
  text: '你好',
};

const cloned = (usage?: CloneVoiceResponse['usage']): CloneVoiceResponse => ({
  model: 'speech-2.8-turbo',
  name: 'Character Voice',
  usage,
  voiceId: 'lobe0_voice123',
});

describe('ModelRuntime cloneVoice', () => {
  it('passes payload and options through to the provider and returns its response', async () => {
    const { runtime, mockRuntimeAI } = createMockRuntime();
    const response = cloned({ inputCharacters: 4 });
    mockRuntimeAI.cloneVoice.mockResolvedValue(response);

    const options = { user: 'u1' };
    const result = await runtime.cloneVoice(clonePayload, options);

    expect(mockRuntimeAI.cloneVoice).toHaveBeenCalledWith(clonePayload, options);
    expect(result).toBe(response);
  });

  it('resolves to undefined when the provider has no cloneVoice', async () => {
    const runtime = new ModelRuntime({} as any);

    await expect(runtime.cloneVoice(clonePayload)).resolves.toBeUndefined();
  });

  describe('hooks', () => {
    it('runs beforeCloneVoice, forwards usage and routeAttempt to onCloneVoiceFinal', async () => {
      const usage = { cost: 0.000_278_4, inputCharacters: 4 };
      const routeAttempt = { channelId: 'minimax-cn', routerId: 'minimax-speech' };
      const callerOnUsage = vi.fn();
      const beforeCloneVoice = vi.fn();
      const onCloneVoiceFinal = vi.fn();
      const { runtime, mockRuntimeAI } = createMockRuntime({
        beforeCloneVoice,
        onCloneVoiceFinal,
      });
      mockRuntimeAI.cloneVoice.mockImplementation(async (_payload: any, options: any) => {
        await options.onUsage(usage, { routeAttempt });
        return cloned(usage);
      });

      const options = { onUsage: callerOnUsage, user: 'u1' };
      const result = await runtime.cloneVoice(clonePayload, options);

      expect(result?.usage).toEqual(usage);
      expect(beforeCloneVoice).toHaveBeenCalledWith(clonePayload, options);
      expect(beforeCloneVoice.mock.invocationCallOrder[0]).toBeLessThan(
        mockRuntimeAI.cloneVoice.mock.invocationCallOrder[0],
      );
      expect(callerOnUsage).toHaveBeenCalledWith(usage, { routeAttempt });
      expect(onCloneVoiceFinal).toHaveBeenCalledWith(
        { latencyMs: expect.any(Number), routeAttempt, usage },
        { options, payload: clonePayload },
      );
    });

    it('forwards beforeCloneVoice option mutations to the provider', async () => {
      const pricingContext = { plan: 'premium', scope: 'personal' } as const;
      const beforeCloneVoice: ModelRuntimeHooks['beforeCloneVoice'] = async (_p, options) => {
        if (options) options.pricingContext = pricingContext;
      };
      const { runtime, mockRuntimeAI } = createMockRuntime({ beforeCloneVoice });
      mockRuntimeAI.cloneVoice.mockResolvedValue(cloned());

      await runtime.cloneVoice(clonePayload);

      expect(mockRuntimeAI.cloneVoice.mock.calls[0][1]).toMatchObject({ pricingContext });
    });

    it('aborts before the provider call and fires onCloneVoiceError when beforeCloneVoice throws', async () => {
      const budgetError = { errorType: 'InsufficientBudgetForModel' };
      const onCloneVoiceError = vi.fn();
      const { runtime, mockRuntimeAI } = createMockRuntime({
        beforeCloneVoice: vi.fn().mockRejectedValue(budgetError),
        onCloneVoiceError,
      });

      await expect(runtime.cloneVoice(clonePayload)).rejects.toBe(budgetError);
      expect(mockRuntimeAI.cloneVoice).not.toHaveBeenCalled();
      expect(onCloneVoiceError).toHaveBeenCalledWith(budgetError, {
        options: undefined,
        payload: clonePayload,
      });
    });

    it('fires onCloneVoiceError and rethrows when the provider throws', async () => {
      const providerError = { errorType: 'ProviderBizError' };
      const onCloneVoiceError = vi.fn();
      const onCloneVoiceFinal = vi.fn();
      const { runtime, mockRuntimeAI } = createMockRuntime({
        onCloneVoiceError,
        onCloneVoiceFinal,
      });
      mockRuntimeAI.cloneVoice.mockRejectedValue(providerError);

      await expect(runtime.cloneVoice(clonePayload)).rejects.toBe(providerError);
      expect(onCloneVoiceError).toHaveBeenCalledWith(providerError, {
        options: undefined,
        payload: clonePayload,
      });
      expect(onCloneVoiceFinal).not.toHaveBeenCalled();
    });
  });
});
