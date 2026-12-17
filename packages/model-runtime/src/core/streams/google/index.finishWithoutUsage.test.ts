import type { GenerateContentResponse } from '@google/genai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as uuidModule from '../../../utils/uuid';
import { createReadableStream, readStreamChunk as decodeStreamChunks } from '../utils';
import { GoogleGenerativeAIStream } from './index';

describe('GoogleGenerativeAIStream finishReason without usageMetadata', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('should emit stop without ProviderStreamInterrupted on Gemini 3 / multimodal content_part chunk', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('mm1');

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: 'Done' }], role: 'model' },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        modelVersion: 'gemini-3-pro-preview',
      } as unknown as GenerateContentResponse,
    ]);

    const onContentPart = vi.fn();
    const onError = vi.fn();
    const onFinal = vi.fn();

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onContentPart, onError, onFinal },
      payload: { model: 'gemini-3-pro-preview', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_mm1\n',
      'event: content_part\n',
      'data: {"content":"Done","partType":"text"}\n\n',
      'id: chat_mm1\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onContentPart).toHaveBeenCalledWith({
      content: 'Done',
      mimeType: undefined,
      partType: 'text',
      thoughtSignature: undefined,
    });
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        error: undefined,
        finishReason: 'STOP',
        usage: undefined,
        usageMissingDiagnostics: {
          finishReason: 'STOP',
          hasUsageMetadata: false,
          model: 'gemini-3-pro-preview',
          provider: 'google',
          source: 'google_generative_ai',
          terminalEventType: 'GenerateContentResponse.candidates.finishReason',
        },
      }),
    );
  });

  it('should emit stop without ProviderStreamInterrupted on reasoning_part terminal chunk', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('reason1');

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: 'Thinking...', thought: true }], role: 'model' },
            finishReason: 'MAX_TOKENS',
            index: 0,
          },
        ],
        modelVersion: 'gemini-2.5-flash',
      } as unknown as GenerateContentResponse,
    ]);

    const onError = vi.fn();
    const onFinal = vi.fn();

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal },
      payload: { model: 'gemini-2.5-flash', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_reason1\n',
      'event: reasoning_part\n',
      'data: {"content":"Thinking...","inReasoning":true,"partType":"text"}\n\n',
      'id: chat_reason1\n',
      'event: stop\n',
      'data: "MAX_TOKENS"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        error: undefined,
        finishReason: 'MAX_TOKENS',
        usage: undefined,
        usageMissingDiagnostics: expect.objectContaining({
          finishReason: 'MAX_TOKENS',
          hasUsageMetadata: false,
        }),
      }),
    );
  });

  it('should emit stop without ProviderStreamInterrupted on functionCall terminal chunk', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('fn1').mockReturnValueOnce('call1234');

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: {
                    args: { city: 'Tokyo' },
                    name: 'get_weather',
                  },
                },
              ],
              role: 'model',
            },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        modelVersion: 'gemini-2.5-flash',
      } as unknown as GenerateContentResponse,
    ]);

    const onError = vi.fn();
    const onFinal = vi.fn();
    const onToolsCalling = vi.fn();

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal, onToolsCalling },
      payload: { model: 'gemini-2.5-flash', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_fn1\n',
      'event: tool_calls\n',
      'data: [{"function":{"arguments":"{\\"city\\":\\"Tokyo\\"}","name":"get_weather"},"id":"get_weather_0_call1234","index":0,"type":"function"}]\n\n',
      'id: chat_fn1\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onToolsCalling).toHaveBeenCalledTimes(1);
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        error: undefined,
        finishReason: 'STOP',
        usage: undefined,
        usageMissingDiagnostics: expect.objectContaining({
          finishReason: 'STOP',
          hasUsageMetadata: false,
        }),
      }),
    );
  });

  it('should emit stop without ProviderStreamInterrupted on groundingMetadata terminal chunk', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('ground1');

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: 'Search answer' }], role: 'model' },
            finishReason: 'STOP',
            groundingMetadata: {
              groundingChunks: [
                {
                  web: {
                    title: 'Example',
                    uri: 'https://example.com',
                  },
                },
              ],
              webSearchQueries: ['example query'],
            },
            index: 0,
          },
        ],
        modelVersion: 'gemini-2.5-flash',
      } as unknown as GenerateContentResponse,
    ]);

    const onError = vi.fn();
    const onFinal = vi.fn();
    const onGrounding = vi.fn();
    const onText = vi.fn();

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal, onGrounding, onText },
      payload: { model: 'gemini-2.5-flash', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_ground1\n',
      'event: text\n',
      'data: "Search answer"\n\n',
      'id: chat_ground1\n',
      'event: grounding\n',
      'data: {"citations":[{"favicon":"Example","title":"Example","url":"https://example.com"}],"searchQueries":["example query"]}\n\n',
      'id: chat_ground1\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onGrounding).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith('Search answer');
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        error: undefined,
        finishReason: 'STOP',
        text: 'Search answer',
        usage: undefined,
        usageMissingDiagnostics: expect.objectContaining({
          finishReason: 'STOP',
          hasUsageMetadata: false,
        }),
      }),
    );
  });

  it('should preserve final text on plain-text terminal chunk without usageMetadata', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('text1');

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: 'Final sentence.' }], role: 'model' },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        modelVersion: 'gemini-2.5-flash',
      } as unknown as GenerateContentResponse,
    ]);

    const onError = vi.fn();
    const onFinal = vi.fn();
    const onText = vi.fn();

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal, onText },
      payload: { model: 'gemini-2.5-flash', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_text1\n',
      'event: text\n',
      'data: "Final sentence."\n\n',
      'id: chat_text1\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onText).toHaveBeenCalledWith('Final sentence.');
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        error: undefined,
        finishReason: 'STOP',
        text: 'Final sentence.',
        usage: undefined,
        usageMissingDiagnostics: expect.objectContaining({
          finishReason: 'STOP',
          hasUsageMetadata: false,
        }),
      }),
    );
  });

  it('should emit empty text and stop when plain-text terminal chunk has empty text and no usageMetadata', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('empty1');

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: '' }], role: 'model' },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        modelVersion: 'gemini-2.5-flash',
      } as unknown as GenerateContentResponse,
    ]);

    const onError = vi.fn();
    const onFinal = vi.fn();

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal },
      payload: { model: 'gemini-2.5-flash', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_empty1\n',
      'event: text\n',
      'data: ""\n\n',
      'id: chat_empty1\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        error: undefined,
        finishReason: 'STOP',
        text: '',
      }),
    );
  });

  it('should emit base64_image and a single stop on legacy single-image terminal chunk without usageMetadata', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('img1');

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    data: 'AAAA',
                    mimeType: 'image/png',
                  },
                },
              ],
              role: 'model',
            },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        modelVersion: 'gemini-2.0-flash-exp',
      } as unknown as GenerateContentResponse,
    ]);

    const onError = vi.fn();
    const onFinal = vi.fn();

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal },
      payload: { model: 'gemini-2.0-flash-exp', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_img1\n',
      'event: base64_image\n',
      'data: "data:image/png;base64,AAAA"\n\n',
      'id: chat_img1\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        error: undefined,
        finishReason: 'STOP',
      }),
    );
  });
});
