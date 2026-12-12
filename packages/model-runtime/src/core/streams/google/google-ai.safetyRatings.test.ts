import type { GenerateContentResponse } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';

import type { OnFinishData } from '../../../types';
import { GoogleGenerativeAIStream } from './index';

const createReadableStream = (chunks: unknown[]) =>
  new ReadableStream<GenerateContentResponse>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk as GenerateContentResponse);
      }
      controller.close();
    },
  });

const decodeStreamChunks = async (stream: ReadableStream<Uint8Array>): Promise<string[]> => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(decoder.decode(value));
  }

  return chunks;
};

describe('GoogleGenerativeAIStream safetyRatings passthrough', () => {
  it('forwards candidate safetyRatings to onFinal on HTTP 200 STOP without emitting them in SSE', async () => {
    const onFinal = vi.fn<(data: OnFinishData) => void>();
    const rawStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: 'Generated response' }], role: 'model' },
            finishReason: 'STOP',
            index: 0,
            safetyRatings: [
              {
                category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
                probability: 'HIGH',
                probabilityScore: 0.961067,
                severity: 'HARM_SEVERITY_LOW',
                severityScore: 0.5066629,
              },
              {
                category: 'HARM_CATEGORY_HATE_SPEECH',
                probability: 'NEGLIGIBLE',
              },
            ],
          },
        ],
        usageMetadata: {
          candidatesTokenCount: 610,
          promptTokenCount: 100,
          totalTokenCount: 710,
        },
      },
    ]);

    const sseChunks = await decodeStreamChunks(
      GoogleGenerativeAIStream(rawStream, { callbacks: { onFinal } }),
    );
    const sseOutput = sseChunks.join('');

    expect(sseOutput).not.toContain('safetyRatings');
    expect(sseOutput).not.toContain('HARM_CATEGORY_SEXUALLY_EXPLICIT');
    expect(onFinal).toHaveBeenCalledTimes(1);
    expect(onFinal.mock.calls[0][0]).toMatchObject({
      finishReason: 'STOP',
      safetyRatings: [
        {
          category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
          probability: 'HIGH',
          probabilityScore: 0.961067,
          severity: 'HARM_SEVERITY_LOW',
          severityScore: 0.5066629,
        },
        {
          category: 'HARM_CATEGORY_HATE_SPEECH',
          probability: 'NEGLIGIBLE',
        },
      ],
    });
  });

  it('retains the highest-risk safetyRating per category across streamed chunks', async () => {
    const onFinal = vi.fn<(data: OnFinishData) => void>();
    const rawStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: 'Chunk 1 ' }], role: 'model' },
            index: 0,
            safetyRatings: [
              {
                category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
                probability: 'HIGH',
                probabilityScore: 0.95,
              },
              {
                category: 'HARM_CATEGORY_HARASSMENT',
                probability: 'LOW',
              },
            ],
          },
        ],
      },
      {
        candidates: [
          {
            content: { parts: [{ text: 'Chunk 2' }], role: 'model' },
            finishReason: 'STOP',
            index: 0,
            safetyRatings: [
              {
                category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
                probability: 'LOW',
                probabilityScore: 0.12,
              },
              {
                category: 'HARM_CATEGORY_HARASSMENT',
                probability: 'MEDIUM',
              },
            ],
          },
        ],
        usageMetadata: {
          candidatesTokenCount: 20,
          promptTokenCount: 10,
          totalTokenCount: 30,
        },
      },
    ]);

    await decodeStreamChunks(GoogleGenerativeAIStream(rawStream, { callbacks: { onFinal } }));

    expect(onFinal).toHaveBeenCalledTimes(1);
    expect(onFinal.mock.calls[0][0].safetyRatings).toEqual([
      {
        category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
        probability: 'HIGH',
        probabilityScore: 0.95,
      },
      {
        category: 'HARM_CATEGORY_HARASSMENT',
        probability: 'MEDIUM',
      },
    ]);
  });

  it('omits safetyRatings on onFinal when the provider emits none', async () => {
    const onFinal = vi.fn<(data: OnFinishData) => void>();
    const rawStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: 'Clean reply' }], role: 'model' },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        usageMetadata: {
          candidatesTokenCount: 5,
          promptTokenCount: 5,
          totalTokenCount: 10,
        },
      },
    ]);

    await decodeStreamChunks(GoogleGenerativeAIStream(rawStream, { callbacks: { onFinal } }));

    expect(onFinal).toHaveBeenCalledTimes(1);
    expect(onFinal.mock.calls[0][0].safetyRatings).toBeUndefined();
  });
});
