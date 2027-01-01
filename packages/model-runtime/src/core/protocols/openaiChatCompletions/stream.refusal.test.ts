import type OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';

import { createReadableStream, readStreamChunk } from '../../streams/utils';
import { transformResponseToStream } from './nonStreamToStream';
import { OpenAIStream } from './stream';

const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) => ({
  choices: [{ delta, finish_reason: finishReason, index: 0 }],
  id: 'chatcmpl-refusal',
});

const collect = async (stream: ReadableStream) => {
  const onFinal = vi.fn();
  const onText = vi.fn();
  await readStreamChunk(OpenAIStream(stream, { callbacks: { onFinal, onText } }));

  return { final: onFinal.mock.calls[0][0].text, texts: onText.mock.calls.map(([text]) => text) };
};

describe('OpenAIStream refusals', () => {
  it('streams refusal deltas as text', async () => {
    const { final, texts } = await collect(
      createReadableStream([
        chunk({ content: null, refusal: '', role: 'assistant' }),
        chunk({ refusal: 'I cannot help' }),
        chunk({ content: null, refusal: ' with that request.' }),
        chunk({}, 'stop'),
      ]),
    );

    expect(texts).toEqual(['I cannot help', ' with that request.']);
    expect(final).toBe('I cannot help with that request.');
  });

  it('keeps a refusal sent with the finish reason', async () => {
    const { final } = await collect(
      createReadableStream([chunk({ content: '', refusal: 'No.' }, 'stop')]),
    );

    expect(final).toBe('No.');
  });

  it('does not repeat a refusal that is mirrored in content', async () => {
    const { final } = await collect(
      createReadableStream([chunk({ content: 'No.', refusal: 'No.' }), chunk({}, 'stop')]),
    );

    expect(final).toBe('No.');
  });

  it('shows the refusal of a non-streaming completion', async () => {
    const { final } = await collect(
      transformResponseToStream({
        choices: [
          {
            finish_reason: 'stop',
            index: 0,
            logprobs: null,
            message: { content: null, refusal: 'No.', role: 'assistant' },
          },
        ],
        created: 0,
        id: 'chatcmpl-refusal',
        model: 'gpt-4o',
        object: 'chat.completion',
      } as OpenAI.ChatCompletion),
    );

    expect(final).toBe('No.');
  });
});
