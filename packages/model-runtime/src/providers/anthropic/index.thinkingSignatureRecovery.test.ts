// @vitest-environment node
import Anthropic from '@anthropic-ai/sdk';
import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatStreamPayload } from '../../types/chat';
import type { ModelRuntimeDiagnostics } from '../../types/providerDiagnostics';
import { LobeAnthropicAI } from './index';

vi.spyOn(console, 'error').mockImplementation(() => {});

const PREFIX_MISMATCH =
  'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.';

const badRequest = (message: string) =>
  new Anthropic.BadRequestError(
    400,
    { error: { message, type: 'invalid_request_error' }, type: 'error' },
    undefined,
    new Headers(),
  );

/** A tool loop whose step 1 reasoning was signed against an earlier system prompt. */
const toolLoop = (): ChatStreamPayload => ({
  messages: [
    { content: 'Current date: 2026-12-02', role: 'system' },
    { content: 'Fix the failing test.', role: 'user' },
    {
      content: '',
      model: 'claude-opus-5-5',
      provider: 'anthropic',
      reasoning: { content: 'Run the suite first.', signature: 'sig-step-1' },
      role: 'assistant',
      tool_calls: [
        {
          function: { arguments: '{"command":"bun run test"}', name: 'sandbox____run' },
          id: 'tool-1',
          type: 'function',
        },
      ],
    } as any,
    { content: 'FAIL src/sum.test.ts', role: 'tool', tool_call_id: 'tool-1' },
  ],
  model: 'claude-opus-5-5',
  thinking: { type: 'adaptive' } as any,
});

let instance: InstanceType<typeof LobeAnthropicAI>;
let create: Mock;

beforeEach(() => {
  instance = new LobeAnthropicAI({ apiKey: 'test' });
  create = vi.spyOn(instance['client'].messages, 'create') as unknown as Mock;
});

afterEach(() => {
  vi.clearAllMocks();
});

const blockTypes = (body: Anthropic.MessageCreateParams) =>
  body.messages.map((message) =>
    Array.isArray(message.content) ? message.content.map((block) => block.type) : 'text',
  );

describe('LobeAnthropicAI - refused thinking replay', () => {
  it('retries once without thinking blocks and completes the turn', async () => {
    create.mockRejectedValueOnce(badRequest(PREFIX_MISMATCH));
    create.mockResolvedValueOnce(new ReadableStream() as any);
    const diagnostics: ModelRuntimeDiagnostics = {};

    const response = await instance.chat(toolLoop(), { diagnostics });

    expect(response).toBeInstanceOf(Response);
    expect(create).toHaveBeenCalledTimes(2);
    expect(blockTypes(create.mock.calls[0][0])).toEqual([
      'text',
      ['thinking', 'tool_use'],
      ['tool_result'],
    ]);
    expect(blockTypes(create.mock.calls[1][0])).toEqual(['text', ['tool_use'], ['tool_result']]);
    // Traces record the body that was actually answered.
    expect(JSON.stringify(diagnostics.providerRequest?.payload)).not.toContain('sig-step-1');
  });

  it('fails as before on any other 400, without a second request', async () => {
    create.mockRejectedValueOnce(badRequest('max_tokens: Field required'));

    await expect(instance.chat(toolLoop())).rejects.toMatchObject({
      errorType: expect.any(String),
    });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
