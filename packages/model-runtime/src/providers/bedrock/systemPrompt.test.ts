// @vitest-environment node
import { InvokeModelWithResponseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import type { Mock } from 'vitest';
import { describe, expect, it, vi } from 'vitest';

import { createReadableStream } from '../../core/streams/utils';
import { LobeBedrockAI } from './index';

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

vi.mock('@aws-sdk/client-bedrock-runtime', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  InvokeModelWithResponseStreamCommand: vi.fn(),
}));

describe('LobeBedrockAI system prompt', () => {
  it('keeps every system message, in order', async () => {
    const instance = new LobeBedrockAI({
      accessKeyId: 'test-access-key-id',
      accessKeySecret: 'test-access-key-secret',
      region: 'us-west-2',
    });
    vi.spyOn(instance['client'], 'send').mockResolvedValue(
      createReadableStream(['Hello, world!']) as never,
    );

    await instance.chat({
      messages: [
        { content: 'Be brief.', role: 'system' },
        { content: 'Always answer in French.', role: 'system' },
        { content: 'Hello', role: 'user' },
      ],
      model: 'anthropic.claude-v2:1',
      temperature: 0,
    });

    const body = JSON.parse(
      (InvokeModelWithResponseStreamCommand as unknown as Mock).mock.calls[0][0].body,
    );
    expect(body.system).toEqual([
      {
        cache_control: { type: 'ephemeral' },
        text: 'Be brief.\n\nAlways answer in French.',
        type: 'text',
      },
    ]);
  });
});
