// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeOpenAICompatibleRuntime } from '../../core/BaseAI';
import { LobeOpenRouterAI } from './index';

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

let instance: LobeOpenAICompatibleRuntime;

beforeEach(() => {
  instance = new LobeOpenRouterAI({ apiKey: 'test' });
  vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
    new ReadableStream() as any,
  );
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('LobeOpenRouterAI image modalities', () => {
  it('requests image output for Nano Banana ids without an -image suffix', async () => {
    await instance.chat({
      imageResolution: '4K',
      messages: [{ content: 'Generate an image', role: 'user' }],
      model: 'google/gemini-nano-banana-3',
    } as any);

    expect(instance['client'].chat.completions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        image_config: { image_size: '4K' },
        modalities: ['image', 'text'],
      }),
      expect.anything(),
    );
  });

  it('keeps text-only Gemini models without image modalities', async () => {
    await instance.chat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'google/gemini-3-pro-preview',
    });

    expect(instance['client'].chat.completions.create).toHaveBeenCalledWith(
      expect.not.objectContaining({ modalities: expect.anything() }),
      expect.anything(),
    );
  });
});
