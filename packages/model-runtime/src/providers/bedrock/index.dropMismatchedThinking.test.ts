// @vitest-environment node
import { InvokeModelWithResponseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import type { Mock } from 'vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatStreamPayload } from '../../types';
import { LobeBedrockAI } from './index';

vi.mock('@lobechat/business-model-bank/model-config', () => ({ loadModels: async () => [] }));

vi.mock('@aws-sdk/client-bedrock-runtime', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  InvokeModelWithResponseStreamCommand: vi.fn(),
}));

afterEach(() => vi.clearAllMocks());

const send = async (payload: Partial<ChatStreamPayload>) => {
  const runtime = new LobeBedrockAI({
    accessKeyId: 'test-access-key-id',
    accessKeySecret: 'test-access-key-secret',
    region: 'us-west-2',
  });
  vi.spyOn(runtime['client'], 'send').mockResolvedValue(new ReadableStream() as never);
  await runtime.chat({
    messages: [{ content: 'Hello', role: 'user' }],
    model: 'global.anthropic.claude-opus-5-6',
    ...payload,
  });

  const [command] = (InvokeModelWithResponseStreamCommand as unknown as Mock).mock.calls[0];
  return JSON.parse(command.body);
};

describe('dropMismatchedThinking on Bedrock', () => {
  it('sends the setting and its beta in the body', async () => {
    const body = await send({ dropMismatchedThinking: true });

    expect(body.anthropic_beta).toEqual(['thinking-binding-controls-2026-08-01']);
    expect(body.thinking).toMatchObject({
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
      type: 'adaptive',
    });
    expect(body).not.toHaveProperty('dropMismatchedThinking');
  });

  it('sends neither when the option is off', async () => {
    const body = await send({});

    expect(body).not.toHaveProperty('anthropic_beta');
    expect(body.thinking?.block_binding).toBeUndefined();
  });

  it('sends neither while thinking is turned off', async () => {
    const body = await send({
      dropMismatchedThinking: true,
      model: 'global.anthropic.claude-haiku-5-5',
      thinking: { budget_tokens: 0, type: 'disabled' },
    });

    expect(body).not.toHaveProperty('anthropic_beta');
    expect(body.thinking).toEqual({ type: 'disabled' });
  });
});
