// @vitest-environment node
import type OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';

import { readStreamChunk } from '../../streams/utils';
import { transformResponseAPIToStream } from './nonStreamToStream';
import { OpenAIResponsesStream } from './stream';

const createInputOnlyUsage = () => ({
  total_tokens: 5,
  input_tokens: 5,
  output_tokens: 0,
  input_tokens_details: { audio_tokens: 0, cache_read_tokens: 0 },
  output_tokens_details: { audio_tokens: 0, reasoning_tokens: 0 },
});

describe('nonStreamToStream', () => {
  describe('transformResponseAPIToStream', () => {
    it('should transform Response API with text output to stream events correctly', async () => {
      const mockResponse: OpenAI.Responses.Response = {
        id: 'resp_abc123',
        object: 'response',
        status: 'completed',
        status_details: null,
        output: [
          {
            id: 'msg_001',
            object: 'realtime.item',
            type: 'message',
            status: 'completed',
            role: 'assistant',
            content: [
              {
                type: 'output_text',
                text: 'Hello! How can I help you today?',
              } as any,
            ],
          },
        ],
        usage: {
          total_tokens: 20,
          input_tokens: 13,
          output_tokens: 7,
          input_tokens_details: { audio_tokens: 0, cache_read_tokens: 0 },
          output_tokens_details: { audio_tokens: 0, reasoning_tokens: 0 },
        },
        created: 1677652288,
        created_at: 1677652288,
        model: 'gpt-4o-realtime-preview',
      } as any;

      const stream = transformResponseAPIToStream(mockResponse);
      const reader = stream.getReader();
      const events: OpenAI.Responses.ResponseStreamEvent[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      expect(events).toEqual([
        // First event: response.output_text.delta
        {
          delta: 'Hello! How can I help you today?',
          type: 'response.output_text.delta',
        },
        // Second event: response.completed
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.completed',
        },
      ]);
    });

    it('shows every refusal part of a non-streaming response', async () => {
      const onFinal = vi.fn();
      const stream = transformResponseAPIToStream({
        id: 'resp_refusal',
        output: [
          {
            content: [
              { refusal: 'I cannot help', type: 'refusal' },
              { refusal: ' with that request.', type: 'refusal' },
            ],
            id: 'msg_1',
            role: 'assistant',
            status: 'completed',
            type: 'message',
          },
        ],
        status: 'completed',
      } as OpenAI.Responses.Response);

      await readStreamChunk(
        OpenAIResponsesStream(stream, { callbacks: { onFinal }, enableStreaming: false }),
      );

      expect(onFinal).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'I cannot help with that request.' }),
      );
    });

    it('should handle Response API without message output', async () => {
      const mockResponse: OpenAI.Responses.Response = {
        id: 'resp_no_message',
        object: 'response',
        status: 'completed',
        status_details: null,
        output: [
          {
            id: 'audio_001',
            object: 'realtime.item',
            type: 'message' as any,
            status: 'completed',
            // Missing content property
          },
        ],
        usage: createInputOnlyUsage(),
        created: 1677652288,
        created_at: 1677652288,
        model: 'gpt-4o-realtime-preview',
      } as any;

      const stream = transformResponseAPIToStream(mockResponse);
      const reader = stream.getReader();
      const events: OpenAI.Responses.ResponseStreamEvent[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      // Should only produce response.completed event, no text deltas
      expect(events).toEqual([
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.completed',
        },
      ]);
    });

    it('should preserve function calls in a non-streaming response', async () => {
      const functionCall = {
        arguments: '{"description":"Check menus"}',
        call_id: 'call_001',
        id: 'fc_001',
        name: 'lobe-agent____callSubAgent',
        status: 'completed',
        type: 'function_call',
      };
      const mockResponse = {
        id: 'resp_tool_only',
        output: [{ id: 'rs_001', summary: [], type: 'reasoning' }, functionCall],
        status: 'completed',
      } as unknown as OpenAI.Responses.Response;

      const stream = transformResponseAPIToStream(mockResponse);
      const reader = stream.getReader();
      const events: OpenAI.Responses.ResponseStreamEvent[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      expect(events).toEqual([
        {
          item: functionCall,
          output_index: 1,
          sequence_number: 1,
          type: 'response.output_item.added',
        },
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.completed',
        },
      ]);
    });

    it('should preserve encrypted reasoning in a non-streaming response', async () => {
      const reasoning = {
        encrypted_content: 'encrypted-signature',
        id: 'reasoning_001',
        summary: [],
        type: 'reasoning',
      };
      const mockResponse = {
        created_at: 1677652288,
        id: 'resp_reasoning',
        model: 'gpt-5.6-sol',
        object: 'response',
        output: [reasoning],
        status: 'completed',
      } as unknown as OpenAI.Responses.Response;

      const stream = transformResponseAPIToStream(mockResponse);
      const events = [];
      const reader = stream.getReader();

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      expect(events).toEqual([
        {
          item: reasoning,
          output_index: 0,
          sequence_number: 0,
          type: 'response.output_item.done',
        },
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.completed',
        },
      ]);
    });

    it('should handle Response API with message but no text content', async () => {
      const mockResponse: OpenAI.Responses.Response = {
        id: 'resp_no_text',
        object: 'response',
        status: 'completed',
        status_details: null,
        output: [
          {
            id: 'msg_no_text',
            object: 'realtime.item',
            type: 'message',
            status: 'completed',
            role: 'assistant',
            content: [
              {
                type: 'output_text' as any,
                audio: 'base64encodedaudio',
                // No text property
              },
            ],
          },
        ],
        usage: createInputOnlyUsage(),
        created: 1677652288,
        created_at: 1677652288,
        model: 'gpt-4o-realtime-preview',
      } as any;

      const stream = transformResponseAPIToStream(mockResponse);
      const reader = stream.getReader();
      const events: OpenAI.Responses.ResponseStreamEvent[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      // Should only produce response.completed event because message has no text content
      expect(events).toEqual([
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.completed',
        },
      ]);
    });

    it('should handle Response API with message id missing', async () => {
      const mockResponse: OpenAI.Responses.Response = {
        id: 'resp_missing_id',
        object: 'response',
        status: 'completed',
        status_details: null,
        output: [
          {
            // id is missing
            object: 'realtime.item',
            type: 'message',
            status: 'completed',
            role: 'assistant',
            content: [
              {
                type: 'output_text',
                text: 'Response without message ID',
              } as any,
            ],
          },
        ],
        usage: {
          total_tokens: 15,
          input_tokens: 10,
          output_tokens: 5,
          input_tokens_details: { audio_tokens: 0, cache_read_tokens: 0 },
          output_tokens_details: { audio_tokens: 0, reasoning_tokens: 0 },
        },
        created: 1677652288,
        created_at: 1677652288,
        model: 'gpt-4o-realtime-preview',
      } as any;

      const stream = transformResponseAPIToStream(mockResponse);
      const reader = stream.getReader();
      const events: OpenAI.Responses.ResponseStreamEvent[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      expect(events).toEqual([
        {
          delta: 'Response without message ID',
          type: 'response.output_text.delta',
        },
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.completed',
        },
      ]);
    });

    it('should handle empty output array', async () => {
      const mockResponse: OpenAI.Responses.Response = {
        id: 'resp_empty_output',
        object: 'response',
        status: 'completed',
        status_details: null,
        output: [],
        usage: createInputOnlyUsage(),
        created: 1677652288,
        created_at: 1677652288,
        model: 'gpt-4o-realtime-preview',
      } as any;

      const stream = transformResponseAPIToStream(mockResponse);
      const reader = stream.getReader();
      const events: OpenAI.Responses.ResponseStreamEvent[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      // Should only produce response.completed event even with empty output
      expect(events).toEqual([
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.completed',
        },
      ]);
    });

    it('should handle missing output field', async () => {
      const mockResponse: Partial<OpenAI.Responses.Response> = {
        id: 'resp_no_output',
        object: 'response',
        status: 'completed',
        status_details: null,
        // output field is missing
        usage: createInputOnlyUsage(),
        created: 1677652288,
        created_at: 1677652288,
        model: 'gpt-4o-realtime-preview',
      } as any;

      const stream = transformResponseAPIToStream(mockResponse as OpenAI.Responses.Response);
      const reader = stream.getReader();
      const events: OpenAI.Responses.ResponseStreamEvent[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      // Should only produce response.completed event since output is missing
      expect(events).toEqual([
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.completed',
        },
      ]);
    });

    it('should emit response.failed and surface ProviderBizError for status=failed responses', async () => {
      const mockResponse = {
        error: { code: 'rate_limit_exceeded', message: 'Rate limit reached for requests' },
        id: 'resp_failed',
        output: [],
        status: 'failed',
        usage: createInputOnlyUsage(),
      } as unknown as OpenAI.Responses.Response;

      const stream = transformResponseAPIToStream(mockResponse);
      const reader = stream.getReader();
      const events: OpenAI.Responses.ResponseStreamEvent[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      expect(events).toEqual([
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.failed',
        },
      ]);

      const onError = vi.fn();
      const onFinal = vi.fn();
      const protocolStream = OpenAIResponsesStream(transformResponseAPIToStream(mockResponse), {
        callbacks: { onError, onFinal },
        enableStreaming: false,
      });

      const chunks = await readStreamChunk(protocolStream);

      expect(chunks.some((chunk) => chunk.includes('event: error'))).toBe(true);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onFinal).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            message: 'Rate limit reached for requests',
            type: 'ProviderBizError',
          }),
          usage: expect.objectContaining({ totalInputTokens: 5, totalTokens: 5 }),
        }),
      );
    });

    it('should emit response.incomplete and surface finishReason for status=incomplete responses', async () => {
      const mockResponse = {
        id: 'resp_incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [
          {
            content: [{ text: 'Partial answer', type: 'output_text' }],
            id: 'msg_1',
            role: 'assistant',
            status: 'incomplete',
            type: 'message',
          },
        ],
        status: 'incomplete',
        usage: {
          input_tokens: 10,
          input_tokens_details: { audio_tokens: 0, cache_read_tokens: 0 },
          output_tokens: 100,
          output_tokens_details: { audio_tokens: 0, reasoning_tokens: 0 },
          total_tokens: 110,
        },
      } as unknown as OpenAI.Responses.Response;

      const stream = transformResponseAPIToStream(mockResponse);
      const reader = stream.getReader();
      const events: OpenAI.Responses.ResponseStreamEvent[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      expect(events).toEqual([
        {
          delta: 'Partial answer',
          type: 'response.output_text.delta',
        },
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.incomplete',
        },
      ]);

      const onFinal = vi.fn();
      const protocolStream = OpenAIResponsesStream(transformResponseAPIToStream(mockResponse), {
        callbacks: { onFinal },
        enableStreaming: false,
      });

      const chunks = await readStreamChunk(protocolStream);

      expect(chunks.some((chunk) => chunk.includes('event: stop'))).toBe(true);
      expect(onFinal).toHaveBeenCalledWith(
        expect.objectContaining({
          finishReason: 'length',
          text: 'Partial answer',
          usage: expect.objectContaining({ totalOutputTokens: 100, totalTokens: 110 }),
        }),
      );
    });

    it('should preserve reasoning summary items without encrypted_content', async () => {
      const reasoning = {
        id: 'rs_summary_only',
        summary: [{ text: 'Analyze the input first.', type: 'summary_text' }],
        type: 'reasoning',
      };
      const mockResponse = {
        id: 'resp_reasoning_summary',
        output: [
          reasoning,
          {
            content: [{ text: 'Final answer.', type: 'output_text' }],
            id: 'msg_1',
            role: 'assistant',
            status: 'completed',
            type: 'message',
          },
        ],
        status: 'completed',
      } as unknown as OpenAI.Responses.Response;

      const stream = transformResponseAPIToStream(mockResponse);
      const reader = stream.getReader();
      const events: OpenAI.Responses.ResponseStreamEvent[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events.push(value);
      }

      expect(events).toEqual([
        {
          item: reasoning,
          output_index: 0,
          sequence_number: 0,
          type: 'response.output_item.done',
        },
        {
          delta: 'Final answer.',
          type: 'response.output_text.delta',
        },
        {
          response: mockResponse,
          sequence_number: 999,
          type: 'response.completed',
        },
      ]);

      const onFinal = vi.fn();
      const protocolStream = OpenAIResponsesStream(transformResponseAPIToStream(mockResponse), {
        callbacks: { onFinal },
        enableStreaming: false,
      });

      await readStreamChunk(protocolStream);

      expect(onFinal).toHaveBeenCalledWith(
        expect.objectContaining({
          reasoning: expect.objectContaining({
            content: 'Analyze the input first.',
          }),
          text: 'Final answer.',
          thinking: 'Analyze the input first.',
        }),
      );
    });
  });
});
