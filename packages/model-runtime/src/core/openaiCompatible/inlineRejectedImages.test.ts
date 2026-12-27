// @vitest-environment node
import { AgentRuntimeErrorType } from '@lobechat/types';
import OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OpenAIChatMessage } from '../../types';
import { imageUrlToBase64 } from '../../utils/imageToBase64';
import {
  clearInlineImageCache,
  UNAVAILABLE_IMAGE_PLACEHOLDER,
} from '../contextBuilders/inlineImageBudget';
import { createOpenAICompatibleRuntime } from './index';

vi.mock('../../utils/imageToBase64', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  imageUrlToBase64: vi.fn(),
}));

vi.mock('../../utils/getModelPricing', () => ({ getModelPricing: vi.fn() }));

const upstreamError = (message: string) =>
  new OpenAI.APIError(400, { message }, message, new Headers());
const UNREACHABLE =
  '.messages[0].content[1]: Failed to download image from https://files.example.com/a.png';

const Runtime = createOpenAICompatibleRuntime({
  baseURL: 'https://api.example.com/v1',
  provider: 'example',
});

const messages: OpenAIChatMessage[] = [
  {
    content: [
      { text: 'What is this?', type: 'text' },
      { image_url: { url: 'https://files.example.com/a.png' }, type: 'image_url' },
    ],
    role: 'user',
  },
  { content: 'A cat.', role: 'assistant' },
  { content: 'Which breed?', role: 'user' },
];

describe('chat with an image the upstream cannot download', () => {
  let runtime: InstanceType<typeof Runtime>;
  let create: any;
  const imagePart = (call: number, api: 'input' | 'messages' = 'messages') =>
    create.mock.calls[call][0][api][0].content[1];

  beforeEach(() => {
    clearInlineImageCache();
    runtime = new Runtime({ apiKey: 'test' });
    create = vi
      .spyOn(runtime['client'].chat.completions, 'create')
      .mockResolvedValue(new ReadableStream() as any);
    vi.mocked(imageUrlToBase64).mockResolvedValue({ base64: 'QUJD', mimeType: 'image/png' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(imageUrlToBase64).mockReset();
  });

  it('sends the URL first and downloads nothing when that works', async () => {
    await runtime.chat({ messages, model: 'm' });

    expect(create).toHaveBeenCalledTimes(1);
    expect(imagePart(0).image_url.url).toBe('https://files.example.com/a.png');
    expect(imageUrlToBase64).not.toHaveBeenCalled();
  });

  it.each([
    UNREACHABLE,
    'Pass the image as a safe HTTPS URL or a small data:image payload.',
    'Remote image URLs are not supported. Send images inline as base64 data: URLs',
    'Unable to download content from the provided URL before the timeout.',
  ])('sends the image inline once the upstream refuses its URL: %s', async (message) => {
    create.mockRejectedValueOnce(upstreamError(message));

    await runtime.chat({ messages, model: 'm' });

    expect(create).toHaveBeenCalledTimes(2);
    expect(imagePart(1).image_url.url).toBe('data:image/png;base64,QUJD');
  });

  it('does the same on the Responses API', async () => {
    create = vi
      .spyOn(runtime['client'].responses, 'create')
      .mockRejectedValueOnce(upstreamError(UNREACHABLE))
      .mockResolvedValue(new ReadableStream() as any);

    await runtime.chat({ apiMode: 'responses', messages, model: 'm' });

    expect(create).toHaveBeenCalledTimes(2);
    expect(imagePart(1, 'input').image_url).toBe('data:image/png;base64,QUJD');
  });

  it('replaces an image nobody can download with text', async () => {
    create.mockRejectedValueOnce(upstreamError(UNREACHABLE));
    vi.mocked(imageUrlToBase64).mockRejectedValue(new Error('404'));

    await runtime.chat({ messages, model: 'm' });

    expect(imagePart(1)).toEqual({ text: UNAVAILABLE_IMAGE_PLACEHOLDER, type: 'text' });
  });

  it('tries inline once, then reports the download failure', async () => {
    create.mockRejectedValue(upstreamError(UNREACHABLE));

    await expect(runtime.chat({ messages, model: 'm' })).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.RemoteMediaDownloadFailed,
    });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('gives up on an image host that stalls, and on a request stopped meanwhile', async () => {
    create.mockRejectedValue(upstreamError(UNREACHABLE));
    const controller = new AbortController();
    vi.mocked(imageUrlToBase64).mockImplementation(async (_url, options) => {
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      controller.abort();
      throw new Error('timeout');
    });

    await expect(
      runtime.chat({ messages, model: 'm' }, { signal: controller.signal }),
    ).rejects.toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('leaves other failures and stopped requests alone', async () => {
    create.mockRejectedValue(upstreamError('Something else'));
    await expect(runtime.chat({ messages, model: 'm' })).rejects.toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);

    create.mockClear().mockRejectedValue(upstreamError(UNREACHABLE));
    await expect(
      runtime.chat({ messages, model: 'm' }, { signal: AbortSignal.abort() }),
    ).rejects.toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);
  });
});
