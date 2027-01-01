// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { expect, it, vi } from 'vitest';

import { createOpenAICompatibleRuntime } from './index';

it('keeps timed segments only for verbose transcriptions and discards provider internals', async () => {
  const Runtime = createOpenAICompatibleRuntime({ provider: ModelProvider.OpenAI });
  const instance = new Runtime({ apiKey: 'test' });
  const segment = { end: 3.4, start: 1.25, text: 'First step' };
  vi.spyOn(instance['client'].audio.transcriptions, 'create').mockResolvedValue({
    segments: [{ ...segment, tokens: [123] }],
    text: segment.text,
  } as any);
  const file = new File(['clip'], 'clip.mp4', { type: 'video/mp4' });
  const payload = { file, model: 'speech-model' };
  await expect(
    instance.transcribe!({ ...payload, responseFormat: 'verbose_json' }),
  ).resolves.toEqual({
    segments: [segment],
    text: segment.text,
  });
  await expect(instance.transcribe!(payload)).resolves.toEqual({ text: segment.text });
});
