// @vitest-environment node
import type { Content, GenerateContentResponse } from '@google/genai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LobeGoogleAI } from '../../providers/google';
import type { OpenAIChatMessage, UserMessageContentPart } from '../../types';
import { imageUrlToBase64 } from '../../utils/imageToBase64';
import {
  createSignatureChannelId,
  createSignatureScope,
  serializeScopedSignature,
  type SignatureScope,
} from '../../utils/signatureScope';
import { isPublicExternalUrl, parseDataUri, validateExternalUrl } from '../../utils/uriParser';
import { buildGoogleMessage, buildGoogleMessages, GEMINI_MAGIC_THOUGHT_SIGNATURE } from './google';

vi.mock('../../utils/uriParser', () => ({
  isPublicExternalUrl: vi.fn().mockReturnValue(false),
  parseDataUri: vi.fn(),
  validateExternalUrl: vi
    .fn()
    .mockResolvedValue({ contentLength: 0, contentType: '', isValid: false, reason: 'mocked' }),
}));

vi.mock('../../utils/imageToBase64', () => ({
  imageUrlToBase64: vi.fn(),
}));

vi.mock('../../utils/getModelPricing', () => ({
  getModelPricing: vi.fn().mockResolvedValue(undefined),
}));

const thoughtSignatureScope: SignatureScope = { fingerprint: 'a'.repeat(32) };
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ';

const createEmptyStream = async function* (): AsyncGenerator<GenerateContentResponse> {
  // No chunks needed — tests inspect the outgoing request payload.
};

describe('google thoughtSignature role scoping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isPublicExternalUrl).mockReturnValue(false);
    vi.mocked(validateExternalUrl).mockResolvedValue({
      contentLength: 0,
      contentType: '',
      isValid: false,
      reason: 'mocked',
    });
  });

  describe('user role omits thoughtSignature', () => {
    it.each<[string, OpenAIChatMessage]>([
      ['plain text user message', { content: 'Hello', role: 'user' }],
      ['empty string user message', { content: '', role: 'user' }],
      ['system message mapped to user role', { content: 'System prompt', role: 'system' }],
      [
        'unmatched tool message mapped to user role',
        { content: 'Tool output', role: 'tool', tool_call_id: 'missing_call' },
      ],
    ])('omits thoughtSignature for %s', async (_label, message) => {
      const converted = await buildGoogleMessage(message);

      expect(converted.role).toBe('user');
      expect(converted.parts).toHaveLength(1);
      expect(converted.parts?.[0]).not.toHaveProperty('thoughtSignature');
    });

    it('omits thoughtSignature for matched tool functionResponse', async () => {
      const toolCallNameMap = new Map<string, string>([['call_1', 'get_weather']]);
      const converted = await buildGoogleMessage(
        { content: '{"temp":20}', role: 'tool', tool_call_id: 'call_1' },
        toolCallNameMap,
      );

      expect(converted.role).toBe('user');
      expect(converted.parts).toEqual([
        {
          functionResponse: {
            name: 'get_weather',
            response: { result: '{"temp":20}' },
          },
        },
      ]);
      expect(converted.parts?.[0]).not.toHaveProperty('thoughtSignature');
    });

    it.each<{
      label: string;
      part: UserMessageContentPart;
      setup: () => void;
    }>([
      {
        label: 'text part',
        part: { text: 'Describe this', type: 'text' },
        setup: () => {},
      },
      {
        label: 'image_url base64',
        part: { image_url: { url: `data:image/png;base64,${PNG_BASE64}` }, type: 'image_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: PNG_BASE64,
            mimeType: 'image/png',
            type: 'base64',
          });
        },
      },
      {
        label: 'image_url fallback inlineData',
        part: { image_url: { url: 'http://internal.local/image.png' }, type: 'image_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: null,
            mimeType: null,
            type: 'url',
          });
          vi.mocked(imageUrlToBase64).mockResolvedValueOnce({
            base64: PNG_BASE64,
            mimeType: 'image/png',
          });
        },
      },
      {
        label: 'image_url Gemini 3+ external fileData',
        part: { image_url: { url: 'https://example.com/image.png' }, type: 'image_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: null,
            mimeType: null,
            type: 'url',
          });
          vi.mocked(isPublicExternalUrl).mockReturnValueOnce(true);
          vi.mocked(validateExternalUrl).mockResolvedValueOnce({
            contentLength: 1024,
            contentType: 'image/png',
            isValid: true,
          });
        },
      },
      {
        label: 'image_url failed-download omitted text',
        part: { image_url: { url: 'https://example.com/dead.png' }, type: 'image_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: null,
            mimeType: null,
            type: 'url',
          });
          vi.mocked(imageUrlToBase64).mockRejectedValueOnce(new Error('HTTP 404'));
        },
      },
      {
        label: 'video_url base64',
        part: { video_url: { url: 'data:video/mp4;base64,AAAA' }, type: 'video_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: 'AAAA',
            mimeType: 'video/mp4',
            type: 'base64',
          });
        },
      },
      {
        label: 'video_url fallback inlineData',
        part: { video_url: { url: 'http://internal.local/video.mp4' }, type: 'video_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: null,
            mimeType: null,
            type: 'url',
          });
          vi.mocked(imageUrlToBase64).mockResolvedValueOnce({
            base64: 'AAAA',
            mimeType: 'video/mp4',
          });
        },
      },
      {
        label: 'video_url Gemini 3+ external fileData',
        part: { video_url: { url: 'https://example.com/video.mp4' }, type: 'video_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: null,
            mimeType: null,
            type: 'url',
          });
          vi.mocked(isPublicExternalUrl).mockReturnValueOnce(true);
          vi.mocked(validateExternalUrl).mockResolvedValueOnce({
            contentLength: 1024,
            contentType: 'video/mp4',
            isValid: true,
          });
        },
      },
      {
        label: 'video_url failed-download omitted text',
        part: { video_url: { url: 'https://example.com/dead.mp4' }, type: 'video_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: null,
            mimeType: null,
            type: 'url',
          });
          vi.mocked(imageUrlToBase64).mockRejectedValueOnce(new Error('HTTP 404'));
        },
      },
      {
        label: 'audio_url base64',
        part: { audio_url: { url: 'data:audio/mp3;base64,BBBB' }, type: 'audio_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: 'BBBB',
            mimeType: 'audio/mp3',
            type: 'base64',
          });
        },
      },
      {
        label: 'audio_url fallback inlineData',
        part: { audio_url: { url: 'http://internal.local/audio.mp3' }, type: 'audio_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: null,
            mimeType: null,
            type: 'url',
          });
          vi.mocked(imageUrlToBase64).mockResolvedValueOnce({
            base64: 'BBBB',
            mimeType: 'audio/mp3',
          });
        },
      },
      {
        label: 'audio_url Gemini 3+ external fileData',
        part: { audio_url: { url: 'https://example.com/audio.mp3' }, type: 'audio_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: null,
            mimeType: null,
            type: 'url',
          });
          vi.mocked(isPublicExternalUrl).mockReturnValueOnce(true);
          vi.mocked(validateExternalUrl).mockResolvedValueOnce({
            contentLength: 1024,
            contentType: 'audio/mpeg',
            isValid: true,
          });
        },
      },
      {
        label: 'audio_url failed-download omitted text',
        part: { audio_url: { url: 'https://example.com/dead.mp3' }, type: 'audio_url' },
        setup: () => {
          vi.mocked(parseDataUri).mockReturnValueOnce({
            base64: null,
            mimeType: null,
            type: 'url',
          });
          vi.mocked(imageUrlToBase64).mockRejectedValueOnce(new Error('HTTP 404'));
        },
      },
    ])('omits thoughtSignature for user multimodal $label', async ({ part, setup }) => {
      setup();

      const converted = await buildGoogleMessage({ content: [part], role: 'user' }, undefined, {
        model: 'gemini-3-flash-preview',
      });

      expect(converted.role).toBe('user');
      expect(converted.parts).toHaveLength(1);
      expect(converted.parts?.[0]).not.toHaveProperty('thoughtSignature');
    });
  });

  describe('model role preserves thoughtSignature', () => {
    it('attaches magic thoughtSignature to plain text assistant messages', async () => {
      const converted = await buildGoogleMessage({ content: 'Hi there', role: 'assistant' });

      expect(converted).toEqual({
        parts: [{ text: 'Hi there', thoughtSignature: GEMINI_MAGIC_THOUGHT_SIGNATURE }],
        role: 'model',
      });
    });

    it('attaches magic thoughtSignature to every part of multimodal assistant messages', async () => {
      vi.mocked(parseDataUri)
        .mockReturnValueOnce({
          base64: PNG_BASE64,
          mimeType: 'image/png',
          type: 'base64',
        })
        .mockReturnValueOnce({
          base64: null,
          mimeType: null,
          type: 'url',
        })
        .mockReturnValueOnce({
          base64: null,
          mimeType: null,
          type: 'url',
        });
      vi.mocked(isPublicExternalUrl).mockReturnValueOnce(true).mockReturnValueOnce(false);
      vi.mocked(validateExternalUrl).mockResolvedValueOnce({
        contentLength: 1024,
        contentType: 'image/png',
        isValid: true,
      });
      vi.mocked(imageUrlToBase64).mockRejectedValueOnce(new Error('HTTP 404'));

      const converted = await buildGoogleMessage(
        {
          content: [
            { text: 'Generated image:', type: 'text' },
            { image_url: { url: `data:image/png;base64,${PNG_BASE64}` }, type: 'image_url' },
            { image_url: { url: 'https://example.com/generated.png' }, type: 'image_url' },
            { image_url: { url: 'https://example.com/expired.png' }, type: 'image_url' },
          ],
          role: 'assistant',
        },
        undefined,
        { model: 'gemini-3-pro-image-preview' },
      );

      expect(converted.role).toBe('model');
      expect(converted.parts).toEqual([
        { text: 'Generated image:', thoughtSignature: GEMINI_MAGIC_THOUGHT_SIGNATURE },
        {
          inlineData: { data: PNG_BASE64, mimeType: 'image/png' },
          thoughtSignature: GEMINI_MAGIC_THOUGHT_SIGNATURE,
        },
        {
          fileData: { fileUri: 'https://example.com/generated.png', mimeType: 'image/png' },
          thoughtSignature: GEMINI_MAGIC_THOUGHT_SIGNATURE,
        },
        {
          text: '[image omitted: the image could not be downloaded]',
          thoughtSignature: GEMINI_MAGIC_THOUGHT_SIGNATURE,
        },
      ]);
    });

    it('preserves matching scoped functionCall signatures and backfills missing, foreign, and legacy ones', async () => {
      const foreignScope: SignatureScope = { fingerprint: 'b'.repeat(32) };
      const messages: OpenAIChatMessage[] = [
        { content: 'Check weather', role: 'user' },
        {
          content: '',
          role: 'assistant',
          tool_calls: [
            {
              function: { arguments: '{"city":"Paris"}', name: 'weather' },
              id: 'call_scoped',
              thoughtSignature: serializeScopedSignature(
                'real-model-sig',
                thoughtSignatureScope,
                'thought_signature',
              ),
              type: 'function',
            },
            {
              function: { arguments: '{"city":"London"}', name: 'weather' },
              id: 'call_missing',
              type: 'function',
            },
            {
              function: { arguments: '{"city":"Tokyo"}', name: 'weather' },
              id: 'call_foreign',
              thoughtSignature: serializeScopedSignature(
                'foreign-sig',
                foreignScope,
                'thought_signature',
              ),
              type: 'function',
            },
            {
              function: { arguments: '{"city":"Berlin"}', name: 'weather' },
              id: 'call_legacy',
              thoughtSignature: 'legacy-unscoped-sig',
              type: 'function',
            },
          ],
        },
        { content: '{"temp":15}', role: 'tool', tool_call_id: 'call_scoped' },
        { content: '{"temp":12}', role: 'tool', tool_call_id: 'call_missing' },
        { content: '{"temp":22}', role: 'tool', tool_call_id: 'call_foreign' },
        { content: '{"temp":10}', role: 'tool', tool_call_id: 'call_legacy' },
      ];

      const contents = await buildGoogleMessages(messages, { thoughtSignatureScope });

      expect(contents[0].role).toBe('user');
      expect(contents[0].parts?.[0]).not.toHaveProperty('thoughtSignature');

      expect(contents[1].role).toBe('model');
      expect(contents[1].parts?.map((p) => p.thoughtSignature)).toEqual([
        'real-model-sig',
        GEMINI_MAGIC_THOUGHT_SIGNATURE,
        GEMINI_MAGIC_THOUGHT_SIGNATURE,
        GEMINI_MAGIC_THOUGHT_SIGNATURE,
      ]);

      expect(contents[2].role).toBe('user');
      for (const part of contents[2].parts ?? []) {
        expect(part).not.toHaveProperty('thoughtSignature');
      }
    });
  });

  describe('LobeGoogleAI outgoing request payloads', () => {
    it('omits thoughtSignature on user parts and preserves it on model parts in chat()', async () => {
      const instance = new LobeGoogleAI({ apiKey: 'test-key' });
      const generateContentStream = vi
        .spyOn(instance['client'].models, 'generateContentStream')
        .mockResolvedValue(createEmptyStream());

      const channelId = await createSignatureChannelId(
        'https://generativelanguage.googleapis.com',
        'test-key',
      );
      const scope = await createSignatureScope({
        kind: 'thought_signature',
        model: 'gemini-3-flash-preview',
        protocol: 'google_generate_content',
        source: { apiType: 'google', channelId, provider: 'google' },
      });

      await instance.chat({
        messages: [
          { content: 'Turn 1 prompt', role: 'user' },
          { content: 'Turn 1 reply', role: 'assistant' },
          {
            content: '',
            role: 'assistant',
            tool_calls: [
              {
                function: { arguments: '{}', name: 'ping' },
                id: 'call_1',
                thoughtSignature: serializeScopedSignature('sig-chat', scope, 'thought_signature'),
                type: 'function',
              },
            ],
          },
          { content: 'pong', role: 'tool', tool_call_id: 'call_1' },
          { content: 'Turn 2 prompt', role: 'user' },
        ],
        model: 'gemini-3-flash-preview',
      });

      const contents = generateContentStream.mock.calls[0][0].contents as Content[];
      expect(contents.filter((c) => c.role === 'user').flatMap((c) => c.parts ?? [])).toSatisfy(
        (parts: Content['parts']) => parts!.every((part) => !('thoughtSignature' in part)),
      );
      expect(contents[1]).toEqual({
        parts: [{ text: 'Turn 1 reply', thoughtSignature: GEMINI_MAGIC_THOUGHT_SIGNATURE }],
        role: 'model',
      });
      expect(contents[2].parts?.[0].thoughtSignature).toBe('sig-chat');
    });

    it('omits thoughtSignature on user parts and preserves it on model parts in generateObject()', async () => {
      const instance = new LobeGoogleAI({ apiKey: 'test-key' });
      const generateContent = vi
        .spyOn(instance['client'].models, 'generateContent')
        .mockResolvedValue({
          text: '{"ok":true}',
        } as GenerateContentResponse);

      await instance.generateObject({
        messages: [
          { content: 'Return ok', role: 'user' },
          { content: 'Previous reply', role: 'assistant' },
          { content: 'Now return JSON', role: 'user' },
        ],
        model: 'gemini-3-flash-preview',
        schema: {
          name: 'result',
          schema: {
            properties: { ok: { type: 'boolean' } },
            required: ['ok'],
            type: 'object',
          },
        },
      });

      const contents = generateContent.mock.calls[0][0].contents as Content[];
      expect(contents[0].role).toBe('user');
      expect(contents[0].parts?.[0]).not.toHaveProperty('thoughtSignature');
      expect(contents[1]).toEqual({
        parts: [{ text: 'Previous reply', thoughtSignature: GEMINI_MAGIC_THOUGHT_SIGNATURE }],
        role: 'model',
      });
      expect(contents[2].role).toBe('user');
      expect(contents[2].parts?.[0]).not.toHaveProperty('thoughtSignature');
    });
  });
});
