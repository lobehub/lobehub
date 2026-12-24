// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getModelPricing } from '../../utils/getModelPricing';
import { createOpenAICompatibleRuntime } from './index';

vi.mock('../../utils/getModelPricing', () => ({ getModelPricing: vi.fn() }));

const LobeTestAI = createOpenAICompatibleRuntime({
  apiKey: 'test-key',
  baseURL: 'https://api.example.com/v1',
  provider: 'openrouter',
});

const file = new File([new Uint8Array([1, 2, 3])], 'speech.m4a', { type: 'audio/mp4' });

describe('createOpenAICompatibleRuntime transcribe provider-reported cost', () => {
  let instance: InstanceType<typeof LobeTestAI>;

  beforeEach(() => {
    vi.clearAllMocks();
    instance = new LobeTestAI({ apiKey: 'test-key' });
    vi.mocked(getModelPricing).mockResolvedValue({
      units: [
        { name: 'audioInput', rate: 2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 12, strategy: 'fixed', unit: 'millionTokens' },
      ],
    });
  });

  it('reports provider-reported cost on token-billed transcription responses', async () => {
    vi.spyOn(instance['client'].audio.transcriptions, 'create').mockResolvedValue({
      text: 'hello world',
      usage: { cost: 0.000_508, input_tokens: 83, output_tokens: 30, total_tokens: 113 },
    } as any);
    const onUsage = vi.fn();
    const onProviderReportedCost = vi.fn();

    await instance.transcribe!(
      { file, model: 'gemini-3.5-transcribe' },
      { onProviderReportedCost, onUsage },
    );

    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(onProviderReportedCost).toHaveBeenCalledWith(0.000_508);
  });

  it('reports provider-reported cost (including 0) on duration-billed responses', async () => {
    vi.spyOn(instance['client'].audio.transcriptions, 'create').mockResolvedValue({
      text: 'hello world',
      usage: { cost: 0, seconds: 6, type: 'duration' },
    } as any);
    const onUsage = vi.fn();
    const onProviderReportedCost = vi.fn();

    await instance.transcribe!({ file, model: 'whisper-1' }, { onProviderReportedCost, onUsage });

    expect(onUsage).not.toHaveBeenCalled();
    expect(onProviderReportedCost).toHaveBeenCalledWith(0);
  });

  it('skips onProviderReportedCost when usage.cost is absent or response is plain text', async () => {
    const create = vi.spyOn(instance['client'].audio.transcriptions, 'create');
    const onProviderReportedCost = vi.fn();

    create.mockResolvedValueOnce({
      text: 'hello world',
      usage: { input_tokens: 83, output_tokens: 30, total_tokens: 113 },
    } as any);
    await instance.transcribe!({ file, model: 'gpt-4o-transcribe' }, { onProviderReportedCost });

    create.mockResolvedValueOnce('hello world' as any);
    await instance.transcribe!(
      { file, model: 'whisper-1', responseFormat: 'text' },
      { onProviderReportedCost },
    );

    expect(onProviderReportedCost).not.toHaveBeenCalled();
  });
});
