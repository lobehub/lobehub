// @vitest-environment node
import {
  InvokeModelWithResponseStreamCommand,
  ValidationException,
} from '@aws-sdk/client-bedrock-runtime';
import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatStreamPayload } from '../../types/chat';
import { LobeBedrockAI } from './index';

vi.spyOn(console, 'error').mockImplementation(() => {});

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

vi.mock('@aws-sdk/client-bedrock-runtime', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  InvokeModelWithResponseStreamCommand: vi.fn(),
}));

const MODEL = 'global.anthropic.claude-opus-5-5';
const PREFIX_MISMATCH =
  'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.';

const toolLoop = (): ChatStreamPayload => ({
  messages: [
    { content: 'Fix the failing test.', role: 'user' },
    {
      content: '',
      model: MODEL,
      provider: 'bedrock',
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
  model: MODEL,
  thinking: { type: 'adaptive' } as any,
});

const sentBodies = () =>
  (InvokeModelWithResponseStreamCommand as unknown as Mock).mock.calls.map(
    ([input]) => JSON.parse(input.body) as { messages: { content: { type: string }[] }[] },
  );

const assistantBlockTypes = (body: ReturnType<typeof sentBodies>[number]) =>
  body.messages[1].content.map((block) => block.type);

let instance: LobeBedrockAI;
let send: Mock;

beforeEach(() => {
  instance = new LobeBedrockAI({
    accessKeyId: 'test-access-key-id',
    accessKeySecret: 'test-access-key-secret',
    region: 'us-west-2',
  });
  send = vi.spyOn(instance['client'], 'send') as unknown as Mock;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('LobeBedrockAI - refused thinking replay', () => {
  it('retries once without thinking blocks and completes the turn', async () => {
    send.mockRejectedValueOnce(
      new ValidationException({ $metadata: { httpStatusCode: 400 }, message: PREFIX_MISMATCH }),
    );
    send.mockResolvedValueOnce({ $metadata: { httpStatusCode: 200 }, body: [] });

    const response = await instance.chat(toolLoop());

    expect(response).toBeInstanceOf(Response);
    expect(send).toHaveBeenCalledTimes(2);
    const [first, retry] = sentBodies();
    expect(assistantBlockTypes(first)).toEqual(['thinking', 'tool_use']);
    expect(assistantBlockTypes(retry)).toEqual(['tool_use']);
  });

  it('fails as before on any other validation error, without a second request', async () => {
    send.mockRejectedValueOnce(
      new ValidationException({
        $metadata: { httpStatusCode: 400 },
        message: 'max_tokens: Field required',
      }),
    );

    await expect(instance.chat(toolLoop())).rejects.toMatchObject({ provider: 'bedrock' });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
