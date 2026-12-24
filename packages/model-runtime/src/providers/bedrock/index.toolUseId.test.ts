// @vitest-environment node
import {
  InvokeModelCommand,
  InvokeModelWithResponseStreamCommand,
} from '@aws-sdk/client-bedrock-runtime';
import type { Mock } from 'vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LobeBedrockAI } from './index';

vi.mock('@aws-sdk/client-bedrock-runtime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  InvokeModelCommand: vi.fn(),
  InvokeModelWithResponseStreamCommand: vi.fn(),
}));

const claude = 'global.anthropic.claude-sonnet-5-5';

afterEach(() => {
  vi.clearAllMocks();
});

describe('LobeBedrockAI tool call IDs', () => {
  it.each([
    ['chat', 'Claude', claude],
    ['chat', 'a Kimi name mapped to Claude', 'kimi-latest'],
    ['generateObject', 'Claude', claude],
    ['generateObject', 'a Kimi name mapped to Claude', 'kimi-latest'],
  ] as const)(
    "should send another provider's IDs in the format Claude accepts: %s with %s",
    async (method, _, model) => {
      const instance = new LobeBedrockAI({
        accessKeyId: 'test-access-key-id',
        accessKeySecret: 'test-access-key-secret',
        modelIdMapping: { 'kimi-latest': claude },
        region: 'us-east-1',
      });
      vi.spyOn(instance['client'], 'send').mockResolvedValue(
        (method === 'chat'
          ? new ReadableStream()
          : { body: new TextEncoder().encode('{"content":[]}') }) as any,
      );

      await instance[method]({
        messages: [
          {
            content: '',
            role: 'assistant',
            tool_calls: [
              {
                function: { arguments: '{}', name: 'search' },
                id: 'functions.search:0',
                type: 'function',
              },
            ],
          },
          { content: 'found', role: 'tool', tool_call_id: 'functions.search:0' },
        ],
        model,
        schema: { name: 'answer', schema: { properties: {}, type: 'object' } },
      } as any);

      const command = method === 'chat' ? InvokeModelWithResponseStreamCommand : InvokeModelCommand;
      const { body, modelId } = (command as unknown as Mock).mock.calls[0][0];
      expect(modelId).toBe(claude);
      expect(body.match(/functions[^"]+/g)).toEqual([
        'functions_x2e_search_x3a_0',
        'functions_x2e_search_x3a_0',
      ]);
    },
  );
});
