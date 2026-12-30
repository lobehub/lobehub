// @vitest-environment node
import type { GenerateContentResponse } from '@google/genai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRuntimeErrorType } from '../../types/error';
import { LobeGoogleAI } from './index';

vi.spyOn(console, 'error').mockImplementation(() => {});

const readSSE = async (response: Response): Promise<string[]> => {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(decoder.decode(value, { stream: true }));
  }

  return chunks;
};

describe('LobeGoogleAI stream disconnect classification', () => {
  let instance: LobeGoogleAI;

  beforeEach(() => {
    instance = new LobeGoogleAI({ apiKey: 'test' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['undici terminated', new TypeError('terminated')],
    [
      'undici terminated with ECONNRESET cause',
      new TypeError('terminated', { cause: new Error('read ECONNRESET') }),
    ],
    ['socket hang up', new Error('socket hang up')],
    ['other side closed', new Error('other side closed')],
    ['mid-stream upstream request failed', new Error('Upstream request failed')],
    ['mid-stream sanitized failure', new Error('The request failed before the response finished')],
  ])(
    'classifies transport-layer %s during streaming as ProviderStreamInterrupted',
    async (_label, thrownError) => {
      async function* failingStream(): AsyncGenerator<GenerateContentResponse> {
        yield {
          candidates: [
            {
              content: { parts: [{ text: 'partial' }], role: 'model' },
              index: 0,
            },
          ],
          text: 'partial',
        } as unknown as GenerateContentResponse;
        throw thrownError;
      }

      vi.spyOn(instance['client'].models, 'generateContentStream').mockResolvedValue(
        failingStream(),
      );

      const onError = vi.fn();
      const response = await instance.chat(
        {
          messages: [{ content: 'hi', role: 'user' }],
          model: 'gemini-2.5-flash',
          stream: true,
        },
        { callback: { onError } },
      );

      const sse = (await readSSE(response)).join('');

      expect(sse).toContain('event: error');
      expect(sse).toContain(`"type":"${AgentRuntimeErrorType.ProviderStreamInterrupted}"`);
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({
          type: AgentRuntimeErrorType.ProviderStreamInterrupted,
        }),
      );
    },
  );
});
