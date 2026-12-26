// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { LobeVertexAI } from '../vertexai';
import { LobeGoogleAI } from './index';

vi.mock('../../utils/getModelPricing', () => ({
  getModelPricing: vi.fn(),
}));

const createMockStream = () => ({
  async *[Symbol.asyncIterator]() {
    yield {
      candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' }, finishReason: 'STOP' }],
      usageMetadata: { candidatesTokenCount: 1, promptTokenCount: 1, totalTokenCount: 2 },
    };
  },
});

describe('LobeGoogleAI safetyBlockThreshold', () => {
  it('defaults to BLOCK_NONE when safetyBlockThreshold is unset', async () => {
    const instance = new LobeGoogleAI({ apiKey: 'test-key' });
    const spy = vi
      .spyOn(instance['client'].models, 'generateContentStream')
      .mockResolvedValue(createMockStream() as any);

    await instance.chat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gemini-3-pro-preview',
      temperature: 0,
    });

    const safetySettings = spy.mock.calls[0][0].config?.safetySettings;
    expect(safetySettings).toHaveLength(4);
    expect(safetySettings?.every((item: any) => item.threshold === 'BLOCK_NONE')).toBe(true);
  });

  it('applies safetyBlockThreshold override to chat and generateObject', async () => {
    const instance = new LobeGoogleAI({
      apiKey: 'test-key',
      safetyBlockThreshold: 'BLOCK_ONLY_HIGH',
    });
    const streamSpy = vi
      .spyOn(instance['client'].models, 'generateContentStream')
      .mockResolvedValue(createMockStream() as any);
    const generateSpy = vi
      .spyOn(instance['client'].models, 'generateContent')
      .mockResolvedValue({ text: '{"ok":true}' } as any);

    await instance.chat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gemini-3-pro-preview',
      temperature: 0,
    });

    const chatSettings = streamSpy.mock.calls[0][0].config?.safetySettings;
    expect(chatSettings?.every((item: any) => item.threshold === 'BLOCK_ONLY_HIGH')).toBe(true);

    await instance.generateObject({
      messages: [{ content: 'Return JSON', role: 'user' }],
      model: 'gemini-3-pro-preview',
      schema: {
        name: 'result',
        schema: { properties: { ok: { type: 'boolean' } }, type: 'object' },
      },
    } as any);

    const objectSettings = generateSpy.mock.calls[0][0].config?.safetySettings;
    expect(objectSettings?.every((item: any) => item.threshold === 'BLOCK_ONLY_HIGH')).toBe(true);
  });

  it('ignores invalid safetyBlockThreshold values and falls back to BLOCK_NONE', async () => {
    const instance = new LobeGoogleAI({
      apiKey: 'test-key',
      safetyBlockThreshold: 'INVALID_THRESHOLD',
    });
    const spy = vi
      .spyOn(instance['client'].models, 'generateContentStream')
      .mockResolvedValue(createMockStream() as any);

    await instance.chat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gemini-3-pro-preview',
      temperature: 0,
    });

    const safetySettings = spy.mock.calls[0][0].config?.safetySettings;
    expect(safetySettings?.every((item: any) => item.threshold === 'BLOCK_NONE')).toBe(true);
  });

  it('forwards safetyBlockThreshold through LobeVertexAI.initFromVertexAI', async () => {
    const instance = LobeVertexAI.initFromVertexAI({
      project: 'test-project',
      safetyBlockThreshold: 'BLOCK_ONLY_HIGH',
    });
    const spy = vi
      .spyOn(instance['client'].models, 'generateContentStream')
      .mockResolvedValue(createMockStream() as any);

    await instance.chat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gemini-3-pro-preview',
      temperature: 0,
    });

    const safetySettings = spy.mock.calls[0][0].config?.safetySettings;
    expect(safetySettings?.every((item: any) => item.threshold === 'BLOCK_ONLY_HIGH')).toBe(true);
  });
});
