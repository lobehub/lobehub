import type { GenerateContentResponse } from '@google/genai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRuntimeErrorType } from '../../../types/error';
import * as uuidModule from '../../../utils/uuid';
import { createReadableStream, readStreamChunk as decodeStreamChunks } from '../utils';
import { GoogleGenerativeAIStream } from './index';

describe('GoogleGenerativeAIStream finishReason without usageMetadata', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('should emit stop and avoid ProviderStreamInterrupted for Gemini 3 multimodal text chunks', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('g3');
    const onError = vi.fn();
    const onFinal = vi.fn();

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

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal },
      payload: { model: 'gemini-3-pro-preview', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_g3\n',
      'event: content_part\n',
      'data: {"content":"Done","partType":"text"}\n\n',
      'id: chat_g3\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        error: undefined,
        finishReason: 'STOP',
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

  it('should emit stop for reasoning chunks finishing without usageMetadata', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('reason');
    const onError = vi.fn();
    const onFinal = vi.fn();

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: 'Thinking...', thought: true }], role: 'model' },
            finishReason: 'MAX_TOKENS',
            index: 0,
          },
        ],
        modelVersion: 'gemini-2.5-pro',
      } as unknown as GenerateContentResponse,
    ]);

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal },
      payload: { model: 'gemini-2.5-pro', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_reason\n',
      'event: reasoning_part\n',
      'data: {"content":"Thinking...","inReasoning":true,"partType":"text"}\n\n',
      'id: chat_reason\n',
      'event: stop\n',
      'data: "MAX_TOKENS"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        error: undefined,
        finishReason: 'MAX_TOKENS',
        usageMissingDiagnostics: {
          finishReason: 'MAX_TOKENS',
          hasUsageMetadata: false,
          model: 'gemini-2.5-pro',
          provider: 'google',
          source: 'google_generative_ai',
          terminalEventType: 'GenerateContentResponse.candidates.finishReason',
        },
      }),
    );
  });

  it('should emit stop for function call chunks finishing without usageMetadata', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('fc').mockReturnValueOnce('call_1');
    const onError = vi.fn();
    const onFinal = vi.fn();

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: {
              parts: [{ functionCall: { args: { city: 'Tokyo' }, name: 'get_weather' } }],
              role: 'model',
            },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        modelVersion: 'gemini-2.5-flash',
      } as unknown as GenerateContentResponse,
    ]);

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal },
      payload: { model: 'gemini-2.5-flash', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_fc\n',
      'event: tool_calls\n',
      'data: [{"function":{"arguments":"{\\"city\\":\\"Tokyo\\"}","name":"get_weather"},"id":"get_weather_0_call_1","index":0,"type":"function"}]\n\n',
      'id: chat_fc\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        finishReason: 'STOP',
        toolsCalling: [
          expect.objectContaining({
            function: { arguments: '{"city":"Tokyo"}', name: 'get_weather' },
            id: 'get_weather_0_call_1',
            type: 'function',
          }),
        ],
        usageMissingDiagnostics: {
          finishReason: 'STOP',
          hasUsageMetadata: false,
          model: 'gemini-2.5-flash',
          provider: 'google',
          source: 'google_generative_ai',
          terminalEventType: 'GenerateContentResponse.candidates.finishReason',
        },
      }),
    );
  });

  it('should emit stop for grounding chunks finishing without usageMetadata', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('grd');
    const onError = vi.fn();
    const onFinal = vi.fn();

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: 'Search answer' }], role: 'model' },
            finishReason: 'STOP',
            groundingMetadata: {
              groundingChunks: [{ web: { title: 'Example', uri: 'https://example.com' } }],
              webSearchQueries: ['example'],
            },
            index: 0,
          },
        ],
        modelVersion: 'gemini-2.5-flash',
      } as unknown as GenerateContentResponse,
    ]);

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal },
      payload: { model: 'gemini-2.5-flash', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_grd\n',
      'event: text\n',
      'data: "Search answer"\n\n',
      'id: chat_grd\n',
      'event: grounding\n',
      'data: {"citations":[{"favicon":"Example","title":"Example","url":"https://example.com"}],"searchQueries":["example"]}\n\n',
      'id: chat_grd\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        finishReason: 'STOP',
        grounding: {
          citations: [{ favicon: 'Example', title: 'Example', url: 'https://example.com' }],
          searchQueries: ['example'],
        },
        text: 'Search answer',
        usageMissingDiagnostics: {
          finishReason: 'STOP',
          hasUsageMetadata: false,
          model: 'gemini-2.5-flash',
          provider: 'google',
          source: 'google_generative_ai',
          terminalEventType: 'GenerateContentResponse.candidates.finishReason',
        },
      }),
    );
  });

  it('should preserve final plain text when finishReason arrives without usageMetadata', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('txt');
    const onError = vi.fn();
    const onFinal = vi.fn();
    const onText = vi.fn();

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

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal, onText },
      payload: { model: 'gemini-2.5-flash', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_txt\n',
      'event: text\n',
      'data: "Final sentence."\n\n',
      'id: chat_txt\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith('Final sentence.');
    expect(onError).not.toHaveBeenCalled();
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        finishReason: 'STOP',
        text: 'Final sentence.',
        usageMissingDiagnostics: {
          finishReason: 'STOP',
          hasUsageMetadata: false,
          model: 'gemini-2.5-flash',
          provider: 'google',
          source: 'google_generative_ai',
          terminalEventType: 'GenerateContentResponse.candidates.finishReason',
        },
      }),
    );
  });

  it('should emit a single stop for legacy single-image chunks finishing without usageMetadata', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('img');
    const onError = vi.fn();
    const onFinal = vi.fn();

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: {
              parts: [{ inlineData: { data: 'iVBORw0KGgo=', mimeType: 'image/png' } }],
              role: 'model',
            },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        modelVersion: 'gemini-2.0-flash-exp',
      } as unknown as GenerateContentResponse,
    ]);

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError, onFinal },
      payload: { model: 'gemini-2.0-flash-exp', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_img\n',
      'event: base64_image\n',
      'data: "data:image/png;base64,iVBORw0KGgo="\n\n',
      'id: chat_img\n',
      'event: stop\n',
      'data: "STOP"\n\n',
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(onFinal).toHaveBeenCalledWith(
      expect.objectContaining({
        finishReason: 'STOP',
        usageMissingDiagnostics: {
          finishReason: 'STOP',
          hasUsageMetadata: false,
          model: 'gemini-2.0-flash-exp',
          provider: 'google',
          source: 'google_generative_ai',
          terminalEventType: 'GenerateContentResponse.candidates.finishReason',
        },
      }),
    );
  });

  it('should still emit ProviderStreamInterrupted when stream ends without finishReason', async () => {
    vi.spyOn(uuidModule, 'nanoid').mockReturnValueOnce('truncated');
    const onError = vi.fn();

    const mockGoogleStream = createReadableStream([
      {
        candidates: [
          {
            content: { parts: [{ text: 'Partial output' }], role: 'model' },
            index: 0,
          },
        ],
        modelVersion: 'gemini-3-pro-preview',
      } as unknown as GenerateContentResponse,
    ]);

    const protocolStream = GoogleGenerativeAIStream(mockGoogleStream, {
      callbacks: { onError },
      payload: { model: 'gemini-3-pro-preview', provider: 'google' },
    });

    const chunks = await decodeStreamChunks(protocolStream);

    expect(chunks).toEqual([
      'id: chat_truncated\n',
      'event: content_part\n',
      'data: {"content":"Partial output","partType":"text"}\n\n',
      'id: chat_truncated\n',
      'event: error\n',
      `data: ${JSON.stringify({
        body: { name: 'Stream parsing error', reason: 'unexpected_end' },
        message: 'Stream ended unexpectedly',
        name: 'Stream parsing error',
        type: AgentRuntimeErrorType.ProviderStreamInterrupted,
      })}\n\n`,
    ]);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
