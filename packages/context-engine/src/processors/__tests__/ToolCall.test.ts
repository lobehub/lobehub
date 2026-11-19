import { describe, expect, it, vi } from 'vitest';

import type { Message, PipelineContext } from '../../types';
import { GroupMessageFlattenProcessor } from '../GroupMessageFlatten';
import type { ToolCallConfig } from '../ToolCall';
import {
  AWAITING_USER_TOOL_RESULT_CONTENT,
  DISMISSED_TOOL_RESULT_CONTENT,
  PENDING_TOOL_RESULT_CONTENT,
  ToolCallProcessor,
} from '../ToolCall';

describe('ToolCallProcessor', () => {
  const createContext = (messages: any[]): PipelineContext => ({
    initialState: {
      messages: [],
      model: 'test-model',
      provider: 'test-provider',
    },
    isAborted: false,
    messages,
    metadata: {
      maxTokens: 4000,
      model: 'test-model',
    },
  });

  const defaultConfig: ToolCallConfig = {
    model: 'gpt-4',
    provider: 'openai',
  };

  describe('process - assistant messages', () => {
    it('should convert tools to tool_calls format', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: '',
          id: 'msg1',
          role: 'assistant',
          tools: [
            {
              apiName: 'search',
              arguments: '{"query":"test"}',
              id: 'call_1',
              identifier: 'web',
              type: 'builtin',
            },
          ],
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages).toHaveLength(1);
      expect(result.messages[0].role).toBe('assistant');
      expect(result.messages[0].tool_calls).toEqual([
        {
          function: {
            arguments: '{"query":"test"}',
            name: 'web.search',
          },
          id: 'call_1',
          type: 'function',
        },
      ]);
    });

    it('should pass through thoughtSignature when present', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: '',
          id: 'msg1',
          role: 'assistant',
          tools: [
            {
              apiName: 'search',
              arguments: '{"query":"test"}',
              id: 'call_1',
              identifier: 'web',
              thoughtSignature: 'Let me search for this information',
              type: 'builtin',
            },
          ],
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages[0].tool_calls).toEqual([
        {
          function: {
            arguments: '{"query":"test"}',
            name: 'web.search',
          },
          id: 'call_1',
          thoughtSignature: 'Let me search for this information',
          type: 'function',
        },
      ]);
    });

    it('should handle missing thoughtSignature', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: '',
          id: 'msg1',
          role: 'assistant',
          tools: [
            {
              apiName: 'search',
              arguments: '{"query":"test"}',
              id: 'call_1',
              identifier: 'web',
              type: 'builtin',
            },
          ],
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages[0].tool_calls[0].thoughtSignature).toBeUndefined();
    });

    it('should use custom genToolCallingName function', async () => {
      const genToolCallingName = vi.fn(
        (identifier, apiName, type) => `custom_${identifier}_${apiName}_${type}`,
      );

      const processor = new ToolCallProcessor({
        ...defaultConfig,
        genToolCallingName,
      });

      const context = createContext([
        {
          content: '',
          role: 'assistant',
          tools: [
            {
              apiName: 'search',
              arguments: '{}',
              id: 'call_1',
              identifier: 'web',
              type: 'builtin',
            },
          ],
        },
      ]);

      const result = await processor.process(context);

      expect(genToolCallingName).toHaveBeenCalledWith('web', 'search', 'builtin');
      expect(result.messages[0].tool_calls[0].function.name).toBe('custom_web_search_builtin');
    });

    it('should handle multiple tool calls', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: '',
          role: 'assistant',
          tools: [
            {
              apiName: 'search',
              arguments: '{"query":"test1"}',
              id: 'call_1',
              identifier: 'web',
            },
            {
              apiName: 'translate',
              arguments: '{"text":"hello"}',
              id: 'call_2',
              identifier: 'utils',
            },
          ],
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages[0].tool_calls).toHaveLength(2);
      expect(result.messages[0].tool_calls[0].function.name).toBe('web.search');
      expect(result.messages[0].tool_calls[1].function.name).toBe('utils.translate');
    });

    it('should remove tool_calls and tools when not supported', async () => {
      const isCanUseFC = vi.fn(() => false);

      const processor = new ToolCallProcessor({
        ...defaultConfig,
        isCanUseFC,
      });

      const context = createContext([
        {
          content: 'Using a tool',
          role: 'assistant',
          tools: [
            {
              apiName: 'search',
              arguments: '{}',
              id: 'call_1',
              identifier: 'web',
            },
          ],
        },
      ]);

      const result = await processor.process(context);

      expect(isCanUseFC).toHaveBeenCalledWith('gpt-4', 'openai');
      expect(result.messages[0]).not.toHaveProperty('tools');
      expect(result.messages[0]).not.toHaveProperty('tool_calls');
      expect(result.messages[0].content).toBe('Using a tool');
      expect(result.messages[0].role).toBe('assistant');
    });

    it('should remove empty tool_calls when not supported', async () => {
      const isCanUseFC = vi.fn(() => false);

      const processor = new ToolCallProcessor({
        ...defaultConfig,
        isCanUseFC,
      });

      const context = createContext([
        {
          content: 'Test',
          role: 'assistant',
          tool_calls: [],
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages[0]).not.toHaveProperty('tool_calls');
      expect(result.messages[0]).not.toHaveProperty('tools');
    });

    it('should keep message when no tools present', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: 'Regular message',
          role: 'assistant',
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages[0]).toEqual({
        content: 'Regular message',
        role: 'assistant',
      });
    });

    // protect against history poisoning from invalid tool_call arguments
    it('should sanitize invalid tool arguments in history to "{}"', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: '',
          id: 'msg1',
          role: 'assistant',
          tools: [
            {
              apiName: 'executeCode',
              // exact shape from the NVIDIA/Qwen trace
              arguments: '{, "description": "Create data models", "language": "python"}',
              id: 'call_1',
              identifier: 'code',
              type: 'builtin',
            },
          ],
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages[0].tool_calls[0].function.arguments).toBe('{}');
    });

    it('should pass through valid tool arguments unchanged (prompt-cache stable)', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const rawArgs = '{"description":"Create data models","language":"python"}';
      const context = createContext([
        {
          content: '',
          id: 'msg1',
          role: 'assistant',
          tools: [
            {
              apiName: 'executeCode',
              arguments: rawArgs,
              id: 'call_1',
              identifier: 'code',
              type: 'builtin',
            },
          ],
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages[0].tool_calls[0].function.arguments).toBe(rawArgs);
    });
  });

  describe('process - tool messages', () => {
    it('should generate tool name from plugin', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: 'Tool result',
          plugin: {
            apiName: 'search',
            identifier: 'web',
            type: 'builtin',
          },
          role: 'tool',
          tool_call_id: 'call_1',
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages[0].name).toBe('web.search');
      expect(result.messages[0].tool_call_id).toBe('call_1');
      expect(result.messages[0].role).toBe('tool');
    });

    // A new user turn can run while a deferred callSubAgent is still parked on
    // its empty placeholder; the model used to read that slot as an empty result.
    it('should replace a still-pending deferred tool placeholder with a running note', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const pending = {
        content: '',
        id: 'msg-tool-1',
        plugin: { apiName: 'callSubAgent', identifier: 'lobe-agent', type: 'builtin' },
        pluginState: { status: 'pending', threadId: 'thd_1' },
        role: 'tool',
        tool_call_id: 'call_1',
      };

      const result = await processor.process(createContext([pending]));

      expect(result.messages[0].content).toBe(PENDING_TOOL_RESULT_CONTENT);
    });

    it('should keep the running note when the turn switched to a model without tool calling', async () => {
      const processor = new ToolCallProcessor({ ...defaultConfig, isCanUseFC: () => false });
      const pending = {
        content: '',
        id: 'msg-tool-1',
        plugin: { apiName: 'callSubAgent', identifier: 'lobe-agent', type: 'builtin' },
        pluginState: { status: 'pending' },
        role: 'tool',
        tool_call_id: 'call_1',
      };

      const result = await processor.process(createContext([pending]));

      expect(result.messages[0]).toMatchObject({
        content: PENDING_TOOL_RESULT_CONTENT,
        role: 'user',
      });
    });

    it('should keep the real result once a deferred tool has been backfilled', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const done = {
        content: 'Rome was founded in 753 BC.',
        id: 'msg-tool-1',
        plugin: { apiName: 'callSubAgent', identifier: 'lobe-agent', type: 'builtin' },
        pluginState: { status: 'completed', threadId: 'thd_1' },
        role: 'tool',
        tool_call_id: 'call_1',
      };
      const emptyCompleted = { ...done, content: '', pluginState: { status: 'completed' } };

      const result = await processor.process(createContext([done, emptyCompleted]));

      expect(result.messages[0].content).toBe('Rome was founded in 753 BC.');
      expect(result.messages[1].content).toBe('');
    });

    describe('late background results', () => {
      const T0 = Date.parse('2026-12-04T11:20:00Z');
      const MIN = 60_000;
      const toolCall = {
        apiName: 'runCommand',
        arguments: '{"command":"winget install ffmpeg"}',
        id: 'call_bg',
        identifier: 'lobe-local-system',
        type: 'builtin',
      };
      const pendingRow = {
        content: '',
        createdAt: T0,
        id: 'msg-tool-bg',
        plugin: toolCall,
        pluginState: {
          asyncShell: { commandId: 'sh-1', startedAt: new Date(T0).toISOString() },
          status: 'pending',
        },
        role: 'tool',
        tool_call_id: 'call_bg',
      };
      const backfilledRow = (finishedAt: number) => ({
        ...pendingRow,
        content: 'Command failed with exit code 1 Duration: 305s',
        pluginError: { message: 'exit 1', type: 'PluginServerError' },
        pluginState: {
          ...pendingRow.pluginState,
          finishedAt: new Date(finishedAt).toISOString(),
          status: 'error',
        },
      });
      const history = (row: object) => [
        { content: 'install ffmpeg', createdAt: T0 - MIN, id: 'u1', role: 'user' },
        {
          content: 'Installing in the background.',
          createdAt: T0 - MIN,
          id: 'a1',
          role: 'assistant',
          tools: [toolCall],
        },
        row,
        // The user steered while the command was still running; the new
        // operation's steps sent the pending placeholder.
        {
          content: 'show the rebar too',
          createdAt: T0 + 2 * MIN,
          id: 'steer-1',
          metadata: { steer: true },
          role: 'user',
        },
        { content: 'Checking progress.', createdAt: T0 + 2 * MIN, id: 'a2', role: 'assistant' },
      ];
      // What reaches the provider once MessageCleanupProcessor has run.
      const wire = (message: Message) => ({
        content: message.content,
        name: message.name,
        role: message.role,
        tool_call_id: message.tool_call_id,
        tool_calls: message.tool_calls,
      });

      // Production: the backfill replaced the placeholder at
      // its original position, so every step after it re-sent the history from
      // that message on without a cache hit.
      it('keeps an already-sent placeholder byte-identical and appends the late result', async () => {
        const processor = new ToolCallProcessor(defaultConfig);
        const sent = await processor.process(createContext(history(pendingRow)));

        const later = await processor.process(
          createContext([
            ...history(backfilledRow(T0 + 5 * MIN)),
            { content: 'Next step.', createdAt: T0 + 2 * MIN, id: 'a3', role: 'assistant' },
          ]),
        );

        expect(sent.messages[2].content).toBe(PENDING_TOOL_RESULT_CONTENT);
        expect(later.messages.slice(0, sent.messages.length).map(wire)).toEqual(
          sent.messages.map(wire),
        );
        expect(later.messages).toHaveLength(sent.messages.length + 2);
        expect(later.messages.at(-1)).toMatchObject({ role: 'user' });
        expect(later.messages.at(-1)!.content).toContain(
          'Command failed with exit code 1 Duration: 305s',
        );
        expect(later.messages.at(-1)!.content).toContain('call_bg');
      });

      // Two consecutive step builds after the result arrived: the second build
      // appends an assistant + tool row, and must keep the first build (late
      // result included) as its byte-identical prefix.
      it('keeps the request append-only across steps when rows carry their own times', async () => {
        const stepRows = (id: string, createdAt: number) => [
          {
            content: '',
            createdAt,
            id: `${id}-assistant`,
            role: 'assistant',
            tools: [{ ...toolCall, arguments: '{"command":"dir"}', id: `call_${id}` }],
          },
          {
            content: `${id} output`,
            createdAt,
            id: `${id}-tool`,
            plugin: toolCall,
            role: 'tool',
            tool_call_id: `call_${id}`,
          },
        ];
        const processor = new ToolCallProcessor(defaultConfig);
        const arrived = [
          ...history(backfilledRow(T0 + 5 * MIN)),
          ...stepRows('s1', T0 + 3 * MIN),
          ...stepRows('s2', T0 + 4 * MIN),
        ];

        const first = await processor.process(createContext(arrived));
        const second = await processor.process(
          createContext([...arrived, ...stepRows('s3', T0 + 6 * MIN)]),
        );

        expect(first.messages.at(-1)?.id).toBe('msg-tool-bg-late-result');
        expect(second.messages.slice(0, first.messages.length).map(wire)).toEqual(
          first.messages.map(wire),
        );
      });

      // Production shape: the server hands the engine `parse().flatList`, so the
      // background call and the steered operation's steps arrive as assistant
      // groups, and GroupMessageFlattenProcessor hoists every row with the
      // `createdAt` its block or tool result carries.
      it('keeps the request append-only across steps of a flattened assistant group', async () => {
        const backfilled = backfilledRow(T0 + 5 * MIN);
        const step = (id: string, createdAt: number) => ({
          content: '',
          createdAt,
          id: `${id}-assistant`,
          tools: [
            {
              ...toolCall,
              arguments: '{"command":"dir"}',
              id: `call_${id}`,
              result: { content: `${id} output`, createdAt, id: `${id}-tool` },
            },
          ],
        });
        const build = async (steps: object[]) => {
          const { messages } = await new GroupMessageFlattenProcessor().process(
            createContext([
              { content: 'install ffmpeg', createdAt: T0 - MIN, id: 'u1', role: 'user' },
              {
                children: [
                  {
                    content: 'Installing in the background.',
                    createdAt: T0 - MIN,
                    id: 'a1',
                    tools: [
                      {
                        ...toolCall,
                        result: {
                          content: backfilled.content,
                          createdAt: T0,
                          error: backfilled.pluginError,
                          id: backfilled.id,
                          state: backfilled.pluginState,
                        },
                      },
                    ],
                  },
                ],
                content: '',
                createdAt: T0 - MIN,
                id: 'a1',
                role: 'assistantGroup',
              },
              {
                content: 'show the rebar too',
                createdAt: T0 + 2 * MIN,
                id: 'steer-1',
                metadata: { steer: true },
                role: 'user',
              },
              {
                children: [
                  { content: 'Checking progress.', createdAt: T0 + 2 * MIN, id: 'a2' },
                  ...steps,
                ],
                content: '',
                createdAt: T0 + 2 * MIN,
                id: 'a2',
                role: 'assistantGroup',
              },
            ]),
          );
          return new ToolCallProcessor(defaultConfig).process(createContext(messages));
        };
        const sent = [step('s1', T0 + 3 * MIN), step('s2', T0 + 4 * MIN)];

        const first = await build(sent);
        const second = await build([...sent, step('s3', T0 + 6 * MIN)]);

        expect(first.messages[2].content).toBe(PENDING_TOOL_RESULT_CONTENT);
        expect(first.messages.at(-1)?.id).toBe('msg-tool-bg-late-result');
        expect(second.messages.slice(0, first.messages.length).map(wire)).toEqual(
          first.messages.map(wire),
        );
      });

      it('places the late result before the first user message sent after it arrived', async () => {
        const processor = new ToolCallProcessor(defaultConfig);
        const nextTurn = {
          content: 'export the video',
          createdAt: T0 + 10 * MIN,
          id: 'u2',
          role: 'user',
        };

        const result = await processor.process(
          createContext([...history(backfilledRow(T0 + 5 * MIN)), nextTurn]),
        );

        expect(result.messages.map((m) => m.id)).toEqual([
          'u1',
          'a1',
          'msg-tool-bg',
          'steer-1',
          'a2',
          'msg-tool-bg-late-result',
          'u2',
        ]);
        expect(result.messages[2].content).toBe(PENDING_TOOL_RESULT_CONTENT);
      });

      it('keeps the result in place when no later turn ran while the call was pending', async () => {
        const processor = new ToolCallProcessor(defaultConfig);
        const resumed = history(backfilledRow(T0 + MIN));

        const result = await processor.process(createContext(resumed));

        expect(result.messages).toHaveLength(resumed.length);
        expect(result.messages[2].content).toBe('Command failed with exit code 1 Duration: 305s');
      });
    });

    // T-14098: a call parked on an approval or in-app form (e.g. the secure
    // credential form) is persisted empty until the user answers. A new turn
    // from a surface that cannot show the card read it as `<empty_content>`.
    describe('unanswered human interventions', () => {
      const credsForm = (pluginIntervention: Record<string, unknown>, content = '') => ({
        content,
        id: 'msg-tool-1',
        plugin: { apiName: 'requestCredsInput', identifier: 'lobe-creds', type: 'builtin' },
        pluginIntervention,
        role: 'tool',
        tool_call_id: 'call_1',
      });

      it('should say a pending intervention is waiting for the user', async () => {
        const processor = new ToolCallProcessor(defaultConfig);

        const result = await processor.process(createContext([credsForm({ status: 'pending' })]));

        expect(result.messages[0].content).toBe(AWAITING_USER_TOOL_RESULT_CONTENT);
      });

      it('should say a dismissed intervention produced no result', async () => {
        const processor = new ToolCallProcessor(defaultConfig);

        const result = await processor.process(
          createContext([credsForm({ status: 'aborted' }), credsForm({ status: 'rejected' })]),
        );

        expect(result.messages[0].content).toBe(DISMISSED_TOOL_RESULT_CONTENT);
        expect(result.messages[1].content).toBe(DISMISSED_TOOL_RESULT_CONTENT);
      });

      it('should keep a written result and an approved empty result as they are', async () => {
        const processor = new ToolCallProcessor(defaultConfig);
        const rejectedWithReason = credsForm(
          { status: 'rejected' },
          'User reject this tool calling with reason: not now',
        );

        const result = await processor.process(
          createContext([rejectedWithReason, credsForm({ status: 'approved' })]),
        );

        expect(result.messages[0].content).toBe(
          'User reject this tool calling with reason: not now',
        );
        expect(result.messages[1].content).toBe('');
      });
    });

    it('should use custom genToolCallingName for tool messages', async () => {
      const genToolCallingName = vi.fn(
        (identifier, apiName, type) => `tool_${identifier}_${apiName}_${type}`,
      );

      const processor = new ToolCallProcessor({
        ...defaultConfig,
        genToolCallingName,
      });

      const context = createContext([
        {
          content: 'Result',
          plugin: {
            apiName: 'search',
            identifier: 'web',
            type: 'plugin',
          },
          role: 'tool',
          tool_call_id: 'call_1',
        },
      ]);

      const result = await processor.process(context);

      expect(genToolCallingName).toHaveBeenCalledWith('web', 'search', 'plugin');
      expect(result.messages[0].name).toBe('tool_web_search_plugin');
    });

    it('should convert tool message to user message when not supported', async () => {
      const isCanUseFC = vi.fn(() => false);

      const processor = new ToolCallProcessor({
        ...defaultConfig,
        isCanUseFC,
      });

      const context = createContext([
        {
          content: 'Tool result',
          name: 'web.search',
          plugin: {
            apiName: 'search',
            identifier: 'web',
          },
          role: 'tool',
          tool_call_id: 'call_1',
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages[0].role).toBe('user');
      expect(result.messages[0].content).toBe('Tool result');
      expect(result.messages[0].name).toBeUndefined();
      expect(result.messages[0].plugin).toBeUndefined();
      expect(result.messages[0].tool_call_id).toBeUndefined();
    });

    it('should handle tool message without plugin', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: 'Result',
          role: 'tool',
          tool_call_id: 'call_1',
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages[0].name).toBeUndefined();
      expect(result.messages[0].role).toBe('tool');
      expect(result.messages[0].tool_call_id).toBe('call_1');
    });
  });

  describe('process - metadata', () => {
    it('should update metadata with processing stats', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: '',
          role: 'assistant',
          tools: [
            {
              apiName: 'search',
              arguments: '{}',
              id: 'call_1',
              identifier: 'web',
            },
          ],
        },
        {
          content: 'Result',
          plugin: {
            apiName: 'search',
            identifier: 'web',
          },
          role: 'tool',
          tool_call_id: 'call_1',
        },
      ]);

      const result = await processor.process(context);

      expect(result.metadata.toolCallProcessed).toBe(2);
      expect(result.metadata.toolCallsConverted).toBe(1);
      expect(result.metadata.toolMessagesConverted).toBe(1);
      expect(result.metadata.supportTools).toBe(true);
    });

    it('should track supportTools when function calling not supported', async () => {
      const isCanUseFC = vi.fn(() => false);

      const processor = new ToolCallProcessor({
        ...defaultConfig,
        isCanUseFC,
      });

      const context = createContext([
        {
          content: 'Test',
          role: 'user',
        },
      ]);

      const result = await processor.process(context);

      expect(result.metadata.supportTools).toBe(false);
    });

    it('should count zero when no tool messages processed', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: 'Regular message',
          role: 'user',
        },
      ]);

      const result = await processor.process(context);

      expect(result.metadata.toolCallProcessed).toBe(0);
      expect(result.metadata.toolCallsConverted).toBe(0);
      expect(result.metadata.toolMessagesConverted).toBe(0);
    });
  });

  describe('process - error handling', () => {
    it('should continue processing when message processing fails', async () => {
      const processor = new ToolCallProcessor(defaultConfig);

      // Create a message that might cause an error but should be handled gracefully
      const context = createContext([
        {
          content: 'Valid message',
          role: 'user',
        },
        {
          content: '',
          // Invalid tools structure
          role: 'assistant',
          tools: null,
        },
        {
          content: 'Another valid message',
          role: 'user',
        },
      ]);

      const result = await processor.process(context);

      // Should process all messages despite potential errors
      expect(result.messages).toHaveLength(3);
    });
  });

  describe('process - mixed scenarios', () => {
    it('should handle conversation with mixed message types', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: 'System prompt',
          role: 'system',
        },
        {
          content: 'User question',
          role: 'user',
        },
        {
          content: '',
          role: 'assistant',
          tools: [
            {
              apiName: 'search',
              arguments: '{"query":"test"}',
              id: 'call_1',
              identifier: 'web',
            },
          ],
        },
        {
          content: 'Search results',
          plugin: {
            apiName: 'search',
            identifier: 'web',
          },
          role: 'tool',
          tool_call_id: 'call_1',
        },
        {
          content: 'Final response',
          role: 'assistant',
        },
      ]);

      const result = await processor.process(context);

      expect(result.messages).toHaveLength(5);
      expect(result.messages[0].role).toBe('system');
      expect(result.messages[1].role).toBe('user');
      expect(result.messages[2].role).toBe('assistant');
      expect(result.messages[2].tool_calls).toBeDefined();
      expect(result.messages[3].role).toBe('tool');
      expect(result.messages[3].name).toBe('web.search');
      expect(result.messages[4].role).toBe('assistant');
    });

    it('should not mutate original context', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const originalMessage = {
        content: '',
        id: 'msg1',
        role: 'assistant',
        tools: [
          {
            apiName: 'search',
            arguments: '{}',
            id: 'call_1',
            identifier: 'web',
          },
        ],
      };
      const context = createContext([originalMessage]);

      await processor.process(context);

      // Original message should be unchanged
      expect(originalMessage).toHaveProperty('tools');
      expect(originalMessage).not.toHaveProperty('tool_calls');
    });

    it('should return valid context after processing', async () => {
      const processor = new ToolCallProcessor(defaultConfig);
      const context = createContext([
        {
          content: 'Test',
          role: 'user',
        },
      ]);

      const result = await processor.process(context);

      expect(result).toBeDefined();
      expect(result.messages).toBeDefined();
      expect(result.metadata).toBeDefined();
      expect(result.metadata.supportTools).toBeDefined();
    });
  });

  describe('isCanUseFC integration', () => {
    it('should call isCanUseFC with correct parameters', async () => {
      const isCanUseFC = vi.fn(() => true);

      const processor = new ToolCallProcessor({
        isCanUseFC,
        model: 'claude-3',
        provider: 'anthropic',
      });

      const context = createContext([
        {
          content: 'Test',
          role: 'user',
        },
      ]);

      await processor.process(context);

      expect(isCanUseFC).toHaveBeenCalledWith('claude-3', 'anthropic');
    });

    it('should default to supporting tools when isCanUseFC not provided', async () => {
      const processor = new ToolCallProcessor({
        model: 'test-model',
        provider: 'test-provider',
      });

      const context = createContext([
        {
          content: '',
          role: 'assistant',
          tools: [
            {
              apiName: 'search',
              arguments: '{}',
              id: 'call_1',
              identifier: 'web',
            },
          ],
        },
      ]);

      const result = await processor.process(context);

      expect(result.metadata.supportTools).toBe(true);
      expect(result.messages[0].tool_calls).toBeDefined();
    });
  });
});
