import type { ContextBuildInput } from '@lobechat/agent-runtime';
import { countRequestPayloadTokens } from '@lobechat/context-engine';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RuntimeExecutorContext } from '../context';
import { ServerContextBuilder } from './ServerContextBuilder';

const processedMessages = [
  { content: 'You are a careful analyst.', role: 'system' },
  { content: 'read the file', role: 'user' },
  {
    content: '',
    role: 'assistant',
    tool_calls: [
      {
        function: { arguments: '{"fileId":"file_1"}', name: 'readAttachment' },
        id: 'call_1',
        type: 'function',
      },
    ],
  },
  { content: 'line of the file\n'.repeat(50), role: 'tool', tool_call_id: 'call_1' },
];
const tools = [
  {
    function: { description: 'Read an attachment', name: 'readAttachment', parameters: {} },
    type: 'function',
  },
];

vi.mock('./serverCallLlmTooling', () => ({
  resolveServerCallLlmTooling: () => ({
    resolved: {
      enabledToolIds: ['builtin-attachments'],
      manifestMap: {},
      promptManifestMap: {},
      sourceMap: {},
      tools,
    },
  }),
}));

vi.mock('./serverCallLlmContextBuilder', () => ({
  buildServerCallLlmContext: async () => ({
    processedMessages,
    shouldReplayAssistantReasoning: false,
  }),
}));

const buildInput = {
  model: 'deepseek-v4-flash',
  payload: { messages: [] },
  provider: 'deepseek',
  state: {},
} as unknown as ContextBuildInput;

describe('ServerContextBuilder', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('accounts the request it builds from the processed messages and sent tools', async () => {
    const builder = new ServerContextBuilder({} as RuntimeExecutorContext);

    const output = await builder.build({
      model: 'deepseek-v4-flash',
      payload: { messages: [] },
      provider: 'deepseek',
      state: {},
    } as unknown as ContextBuildInput);

    expect(output.messages).toBe(processedMessages);
    expect(output.contextAccounting).toEqual(
      countRequestPayloadTokens({ messages: processedMessages, tools }),
    );
    expect(output.contextAccounting?.bySource.toolDefinition).toBeGreaterThan(0);
    expect(output.contextAccounting?.bySource.toolCalls).toBeGreaterThan(0);
  });

  it('logs a context build that takes a second or more', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let now = 0;
    // Each clock read advances 600ms: the build and the token count take 600ms each.
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 600));
    const builder = new ServerContextBuilder({
      operationId: 'op_1',
      stepIndex: 4,
    } as RuntimeExecutorContext);

    const output = await builder.build(buildInput);

    expect(warn).toHaveBeenCalledWith(
      '[%s][%d] slow context build: total=%dms build=%dms %s messages=%d tokens=%s',
      'op_1',
      4,
      1200,
      600,
      'countTokens=600ms',
      processedMessages.length,
      output.contextAccounting?.total,
    );
  });

  it('does not log a fast context build', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await new ServerContextBuilder({} as RuntimeExecutorContext).build(buildInput);

    expect(warn).not.toHaveBeenCalled();
  });
});
