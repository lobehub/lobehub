// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OpenAIChatMessage, UserMessageContentPart } from '../../types';
import * as uriParser from '../../utils/uriParser';
import { buildGoogleMessages, buildGooglePart, GEMINI_MAGIC_THOUGHT_SIGNATURE } from './google';

describe('Google context builder Gemini Helium compatibility', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses fileData for public external URLs on unversioned gemini-helium', async () => {
    vi.spyOn(uriParser, 'validateExternalUrl').mockResolvedValue({
      contentLength: 1024,
      contentType: 'image/png',
      isTooLarge: false,
      isValid: true,
    });

    const content: UserMessageContentPart = {
      image_url: { url: 'https://example.com/chart.png' },
      type: 'image_url',
    };

    const part = await buildGooglePart(content, { model: 'gemini-helium' });

    expect(part).toEqual({
      fileData: {
        fileUri: 'https://example.com/chart.png',
        mimeType: 'image/png',
      },
      thoughtSignature: GEMINI_MAGIC_THOUGHT_SIGNATURE,
    });
  });

  it('preserves function call and response IDs on unversioned gemini-helium', async () => {
    const messages: OpenAIChatMessage[] = [
      { content: 'Check weather', role: 'user' },
      {
        content: '',
        role: 'assistant',
        tool_calls: [
          {
            function: { arguments: '{"location":"Tokyo"}', name: 'get_weather' },
            id: 'call_helium_1',
            type: 'function',
          },
        ],
      },
      {
        content: '{"temperature":18}',
        role: 'tool',
        tool_call_id: 'call_helium_1',
      },
    ];

    const contents = await buildGoogleMessages(messages, { model: 'gemini-helium' });

    expect(contents).toMatchObject([
      { role: 'user' },
      {
        parts: [
          {
            functionCall: {
              args: { location: 'Tokyo' },
              id: 'call_helium_1',
              name: 'get_weather',
            },
          },
        ],
        role: 'model',
      },
      {
        parts: [
          {
            functionResponse: {
              id: 'call_helium_1',
              name: 'get_weather',
              response: { result: '{"temperature":18}' },
            },
          },
        ],
        role: 'user',
      },
    ]);
  });
});
