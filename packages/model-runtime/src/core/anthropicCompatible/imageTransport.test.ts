// @vitest-environment node
import Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LobeAnthropicAI } from '../../providers/anthropic';
import { LobeDeepSeekAnthropicAI } from '../../providers/deepseek';
import { LobeKimiCodingPlanAI } from '../../providers/kimiCodingPlan';
import { LobeMinimaxAnthropicAI } from '../../providers/minimax';
import { LobeMoonshotAnthropicAI } from '../../providers/moonshot';
import type { OpenAIChatMessage } from '../../types';
import { imageUrlToBase64 } from '../../utils/imageToBase64';
import {
  clearInlineImageCache,
  OMITTED_IMAGE_PLACEHOLDER,
} from '../contextBuilders/inlineImageBudget';

vi.mock('../../utils/imageToBase64', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  imageUrlToBase64: vi.fn(),
}));
vi.mock('../../utils/getModelPricing', () => ({ getModelPricing: vi.fn() }));

const url = 'https://files.example.com/a.png';
const urlSource = { type: 'url', url };
const inlineSource = { data: 'QUJD', media_type: 'image/png', type: 'base64' };

const image = (imageUrl = url) => ({ image_url: { url: imageUrl }, type: 'image_url' as const });
const ask = (...urls: string[]): OpenAIChatMessage[] => [
  { content: urls.map((item) => image(item)), role: 'user' },
];
const refusal = (message: string, status = 400) =>
  Anthropic.APIError.generate(
    status,
    { error: { message, type: 'invalid_request_error' }, type: 'error' },
    message,
    new Headers(),
  );

describe('images on Anthropic-compatible runtimes', () => {
  let create: any;
  const blocks = (call = 0): any[] =>
    create.mock.calls[call][0].messages.flatMap((message: any) => message.content);
  const chat = (messages = ask(url), options: Record<string, any> = {}) =>
    new LobeAnthropicAI({ apiKey: 'test', ...options }).chat({
      messages,
      model: 'claude-sonnet-5-5',
    });

  beforeEach(() => {
    clearInlineImageCache();
    vi.stubEnv('LLM_VISION_IMAGE_USE_BASE64', '');
    create = vi
      .spyOn(Anthropic.Messages.prototype, 'create')
      .mockImplementation((async () => new ReadableStream()) as never);
    vi.mocked(imageUrlToBase64).mockResolvedValue({ base64: 'QUJD', mimeType: 'image/png' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.mocked(imageUrlToBase64).mockReset();
  });

  it.each([
    ['Anthropic', LobeAnthropicAI, urlSource],
    ['DeepSeek', LobeDeepSeekAnthropicAI, urlSource],
    ['MiniMax', LobeMinimaxAnthropicAI, urlSource],
    ['Moonshot', LobeMoonshotAnthropicAI, inlineSource],
    ['Kimi Coding Plan', LobeKimiCodingPlanAI, inlineSource],
  ])('%s sends images its own way by default', async (_name, Runtime, source) => {
    await new Runtime({ apiKey: 'test' }).chat({ messages: ask(url), model: 'some-model' });

    expect(blocks()[0].source).toEqual(source);
    expect(imageUrlToBase64).toHaveBeenCalledTimes(source === urlSource ? 0 : 1);
  });

  it('sends base64 when the provider or the deployment asks for it', async () => {
    await chat(undefined, { sendImagesAsBase64: true });
    expect(blocks(0)[0].source).toEqual(inlineSource);

    vi.stubEnv('LLM_VISION_IMAGE_USE_BASE64', '1');
    await chat(undefined, { sendImagesAsBase64: false });
    expect(blocks(1)[0].source).toEqual(inlineSource);
  });

  it('inlines only the images the upstream cannot reach', async () => {
    await chat(
      ask(
        url,
        'http://files.example.com/a.png',
        'https://192.168.1.5/a.png',
        'data:image/png;base64,iVBORw0KGgo=',
      ),
    );

    expect(blocks().map((block) => block.source.type)).toEqual([
      'url',
      'base64',
      'base64',
      'base64',
    ]);
  });

  it('sends images in tool results as URLs', async () => {
    await chat([
      { content: 'Look', role: 'user' },
      {
        content: '',
        role: 'assistant',
        tool_calls: [
          { function: { arguments: '{}', name: 'shot' }, id: 'call_1', type: 'function' },
        ],
      },
      { content: [image()], role: 'tool', tool_call_id: 'call_1' },
    ]);

    const result = blocks().find((block) => block.type === 'tool_result');
    expect(result.content[0].source).toEqual(urlSource);
  });

  it('replaces the oldest images once there are more than 100', async () => {
    const turn = (index: number): OpenAIChatMessage[] => [
      { content: [image(`https://files.example.com/${index}.png`)], role: 'user' },
      { content: 'ok', role: 'assistant' },
    ];
    const turns = (count: number) => Array.from({ length: count }, (_, i) => turn(i)).flat();

    await chat(turns(100));
    expect(blocks(0).filter((block) => block.type === 'image')).toHaveLength(100);

    await chat(turns(101));
    const sent = blocks(1);
    expect(sent.filter((block) => block.type === 'image')).toHaveLength(60);
    expect(sent[0].text).toBe(OMITTED_IMAGE_PLACEHOLDER);
    expect(sent.findLast((block) => block.type === 'image').source.url).toContain('/100.png');
  });

  it.each([
    ['cannot fetch it', 'Failed to download image from https://files.example.com/a.png', 400],
    ['takes no URLs', "messages.0.content.0.image.source.type: Input should be 'base64'", 400],
    ['finds it too large', 'image exceeds the maximum allowed size', 400],
    ['finds the request too large', 'Request too large', 413],
  ])('sends images inline once when the upstream %s', async (_name, message, status) => {
    create.mockRejectedValueOnce(refusal(message, status));

    await chat();

    expect(create).toHaveBeenCalledTimes(2);
    expect(blocks(1)[0].source).toEqual(inlineSource);
  });

  it('does not resend for unrelated failures, or when images were inline already', async () => {
    create.mockRejectedValue(refusal('prompt is too long: 210000 tokens'));
    await expect(chat()).rejects.toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);

    create.mockClear().mockRejectedValue(refusal('Overloaded image service', 529));
    await expect(chat()).rejects.toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);

    create.mockClear().mockRejectedValue(refusal('Could not process image'));
    await expect(chat(undefined, { sendImagesAsBase64: true })).rejects.toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Anthropic', LobeAnthropicAI],
    ['DeepSeek', LobeDeepSeekAnthropicAI],
  ])('treats structured output the same on %s', async (_name, Runtime) => {
    create
      .mockRejectedValueOnce(refusal('Failed to download image from https://files.example.com'))
      .mockResolvedValue({ content: [{ input: { ok: true }, name: 'out', type: 'tool_use' }] });

    const result = await new Runtime({ apiKey: 'test' }).generateObject({
      messages: ask(url) as any,
      model: 'some-model',
      schema: { name: 'out', schema: { properties: {}, type: 'object' } } as any,
    });

    expect(result).toEqual({ ok: true });
    expect(blocks(0)[0].source).toEqual(urlSource);
    expect(blocks(1)[0].source).toEqual(inlineSource);
  });
});
