// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { LobeGoogleAI } from './index';

vi.mock('../../utils/getModelPricing', () => ({
  getModelPricing: vi.fn().mockResolvedValue(undefined),
}));

describe('LobeGoogleAI system prompt', () => {
  it('keeps every system message in the system instruction, in order', async () => {
    const instance = new LobeGoogleAI({ apiKey: 'test' });
    const generateContentStream = vi
      .spyOn(instance['client'].models, 'generateContentStream')
      .mockResolvedValue((async function* () {})());

    await instance.chat({
      messages: [
        { content: 'Be brief.', role: 'system' },
        { content: 'Always answer in French.', role: 'system' },
        { content: 'Say hello.', role: 'user' },
      ],
      model: 'gemini-2.5-flash',
      temperature: 0,
    });

    expect(generateContentStream.mock.calls[0][0].config?.systemInstruction).toBe(
      'Be brief.\n\nAlways answer in French.',
    );
  });
});
