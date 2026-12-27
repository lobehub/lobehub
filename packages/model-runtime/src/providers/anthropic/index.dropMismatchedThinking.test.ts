// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatStreamPayload } from '../../types';
import { LobeAnthropicAI } from './index';

// Pricing lookup loads the model list; inside the Cloud superproject that resolves to a
// module needing Redis, so stub it the way the OpenAI anchoring tests do.
vi.mock('@lobechat/business-model-bank/model-config', () => ({ loadModels: async () => [] }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const BETA = 'thinking-binding-controls-2026-08-01';

const send = async (payload: Partial<ChatStreamPayload>, baseURL?: string) => {
  const runtime = new LobeAnthropicAI({ apiKey: 'test', baseURL });
  const create = vi
    .spyOn(runtime['client'].messages, 'create')
    .mockImplementation(() => Promise.resolve(new ReadableStream()) as never);
  await runtime.chat({
    messages: [{ content: 'Hello', role: 'user' }],
    model: 'claude-opus-5-6',
    ...payload,
  });

  const [body, options] = create.mock.calls[0] as unknown as [
    Record<string, any>,
    { headers?: Record<string, string> },
  ];
  return { beta: options.headers?.['anthropic-beta'], body };
};

describe('dropMismatchedThinking', () => {
  it.each([undefined, 'https://relay.example.com'])(
    'sends the setting and its beta together from the first message (baseURL %s)',
    async (baseURL) => {
      const { beta, body } = await send({ dropMismatchedThinking: true }, baseURL);

      expect(body.thinking).toMatchObject({
        block_binding: { prefix_mismatch_behavior: 'drop_block' },
        type: 'adaptive',
      });
      expect(beta?.split(',')).toContain(BETA);
      expect(body).not.toHaveProperty('dropMismatchedThinking');
    },
  );

  it('keeps the rest of an adaptive thinking config', async () => {
    const thinking = { display: 'summarized', type: 'adaptive' } as ChatStreamPayload['thinking'];
    const { body } = await send({ dropMismatchedThinking: true, thinking });

    expect(body.thinking).toEqual({
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
      display: 'summarized',
      type: 'adaptive',
    });
  });

  it('sends neither when the option is off', async () => {
    const { beta, body } = await send({});

    expect(body.thinking?.block_binding).toBeUndefined();
    expect(beta ?? '').not.toContain(BETA);
  });

  it('sends neither while thinking is turned off, where the setting is a 400', async () => {
    const { beta, body } = await send({
      dropMismatchedThinking: true,
      model: 'claude-haiku-5-5',
      thinking: { budget_tokens: 0, type: 'disabled' },
    });

    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(beta ?? '').not.toContain(BETA);
  });

  it('keeps the betas configured in the environment', async () => {
    vi.stubEnv('ANTHROPIC_BETA_HEADERS', 'configured-beta');
    const { beta } = await send({ dropMismatchedThinking: true });

    expect(beta?.split(',')).toEqual(expect.arrayContaining(['configured-beta', BETA]));
  });
});
