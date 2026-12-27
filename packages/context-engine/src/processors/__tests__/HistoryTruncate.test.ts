import { describe, expect, it } from 'vitest';

import { getSlicedMessages, HistoryTruncateProcessor } from '../HistoryTruncate';

describe('HistoryTruncateProcessor', () => {
  describe('getSlicedMessages', () => {
    const messages = [
      { id: '1', content: 'First', role: 'user' },
      { id: '2', content: 'Second', role: 'assistant' },
      { id: '3', content: 'Third', role: 'user' },
      { id: '4', content: 'Fourth', role: 'assistant' },
      { id: '5', content: 'Fifth', role: 'user' },
    ];

    it('should return all messages when history count is disabled', () => {
      const result = getSlicedMessages(messages, { enableHistoryCount: false });
      expect(result).toEqual(messages);
    });

    it('should return all messages when historyCount is undefined', () => {
      const result = getSlicedMessages(messages, {
        enableHistoryCount: true,
        historyCount: undefined,
      });
      expect(result).toEqual(messages);
    });

    it('should return last N messages based on historyCount', () => {
      const result = getSlicedMessages(messages, {
        enableHistoryCount: true,
        historyCount: 2,
      });
      expect(result).toEqual([
        { id: '4', content: 'Fourth', role: 'assistant' },
        { id: '5', content: 'Fifth', role: 'user' },
      ]);
    });

    it('should include new user message in count when includeNewUserMessage is true', () => {
      const result = getSlicedMessages(messages, {
        enableHistoryCount: true,
        historyCount: 3,
      });

      expect(result).toEqual([
        { id: '3', content: 'Third', role: 'user' },
        { id: '4', content: 'Fourth', role: 'assistant' },
        { id: '5', content: 'Fifth', role: 'user' },
      ]);
    });

    it('should return empty array when historyCount is 0', () => {
      const result = getSlicedMessages(messages, {
        enableHistoryCount: true,
        historyCount: 0,
      });
      expect(result).toEqual([]);
    });

    it('should return empty array when historyCount is negative', () => {
      const result = getSlicedMessages(messages, {
        enableHistoryCount: true,
        historyCount: -1,
      });
      expect(result).toEqual([]);
    });

    it('should return all messages when historyCount exceeds array length', () => {
      const result = getSlicedMessages(messages, {
        enableHistoryCount: true,
        historyCount: 10,
      });
      expect(result).toEqual(messages);
    });

    it('should handle empty message array', () => {
      const result = getSlicedMessages([], {
        enableHistoryCount: true,
        historyCount: 2,
      });
      expect(result).toEqual([]);
    });

    describe('Group-aware truncation', () => {
      it('should count AssistantGroup as a single unit', () => {
        // Simulate: user -> assistant with tools -> tool -> assistant (same agentId)
        const messagesWithGroup = [
          { id: '1', content: 'User message 1', role: 'user' },
          { id: '2', content: 'User message 2', role: 'user' },
          {
            agentId: 'agent-1',
            content: 'First assistant',
            id: '3',
            parentId: '2',
            role: 'assistant',
            tools: [{ id: '4' }],
          },
          { id: '4', content: 'Tool result', parentId: '3', role: 'tool', tool_call_id: 'call-1' },
          {
            agentId: 'agent-1',
            content: 'Second assistant',
            id: '5',
            parentId: '4',
            role: 'assistant',
          },
        ];

        // Groups identified:
        // - Group 0: user message 1 (id: 1)
        // - Group 1: user message 2 (id: 2)
        // - Group 2: AssistantGroup (ids: 3, 4, 5)
        // historyCount: 2 should keep last 2 groups: Group 1 and Group 2
        const result = getSlicedMessages(messagesWithGroup, {
          enableHistoryCount: true,
          historyCount: 2,
        });

        expect(result).toHaveLength(4);
        expect(result.map((m: any) => m.id)).toEqual(['2', '3', '4', '5']);
      });

      it('should stop AssistantGroup chain when agentId changes', () => {
        const messagesWithGroup = [
          { id: '1', content: 'User message', role: 'user' },
          {
            agentId: 'agent-1',
            content: 'First assistant',
            id: '2',
            parentId: '1',
            role: 'assistant',
            tools: [{ id: '3' }],
          },
          { id: '3', content: 'Tool result', parentId: '2', role: 'tool', tool_call_id: 'call-1' },
          {
            agentId: 'agent-2', // Different agent!
            content: 'Second assistant',
            id: '4',
            parentId: '3',
            role: 'assistant',
          },
        ];

        // historyCount: 1 should only keep the last "group"
        // Since agent-2 is different, it's a separate single message
        const result = getSlicedMessages(messagesWithGroup, {
          enableHistoryCount: true,
          historyCount: 1,
        });

        // Should keep only the last message (different agentId breaks the group)
        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('4');
      });

      it('should count AgentCouncil as a single unit', () => {
        const messagesWithCouncil = [
          { id: '1', content: 'User message', role: 'user' },
          {
            id: '2',
            content: 'Tool message',
            metadata: { agentCouncil: true },
            parentId: '1',
            role: 'tool',
          },
          {
            agentId: 'agent-1',
            content: 'Agent 1 response',
            id: '3',
            parentId: '2',
            role: 'assistant',
          },
          {
            agentId: 'agent-2',
            content: 'Agent 2 response',
            id: '4',
            parentId: '2',
            role: 'assistant',
          },
        ];

        // historyCount: 1 should keep the entire council (tool + all children)
        const result = getSlicedMessages(messagesWithCouncil, {
          enableHistoryCount: true,
          historyCount: 1,
        });

        expect(result).toHaveLength(3);
        expect(result.map((m: any) => m.id)).toEqual(['2', '3', '4']);
      });

      it.each([
        ['result_msg_id', { id: 'call', result_msg_id: 'council' }, {}],
        ['tool_call_id', { id: 'call' }, { tool_call_id: 'call' }],
      ] as const)('keeps a supervisor-linked council together via %s', (_, tool, link) => {
        const messages = [
          { id: 'user', role: 'user' },
          { agentId: 'supervisor', id: 'supervisor', role: 'assistant', tools: [tool] },
          {
            ...link,
            id: 'council',
            metadata: { agentCouncil: true },
            parentId: 'supervisor',
            role: 'tool',
          },
          { agentId: 'a', id: 'member1', parentId: 'council', role: 'assistant' },
          { agentId: 'b', id: 'member2', parentId: 'council', role: 'assistant' },
        ];
        const options = { enableHistoryCount: true, historyCount: 1 };

        expect(getSlicedMessages(messages, options)).toEqual(messages.slice(1));

        const summary = {
          agentId: 'supervisor',
          id: 'summary',
          parentId: 'supervisor',
          role: 'assistant',
        };
        expect(getSlicedMessages([...messages, summary], options)).toEqual([summary]);
      });

      it('should count Tasks group as a single unit', () => {
        const messagesWithTasks = [
          { id: '1', content: 'User message', role: 'user' },
          { id: '2', content: 'Tool message', parentId: '1', role: 'tool' },
          { content: 'Task 1', id: '3', parentId: '2', role: 'task' },
          { content: 'Task 2', id: '4', parentId: '2', role: 'task' },
          { content: 'Task 3', id: '5', parentId: '2', role: 'task' },
        ];

        // historyCount: 1 should keep the entire task group (tool + all tasks)
        const result = getSlicedMessages(messagesWithTasks, {
          enableHistoryCount: true,
          historyCount: 1,
        });

        expect(result).toHaveLength(4);
        expect(result.map((m: any) => m.id)).toEqual(['2', '3', '4', '5']);
      });

      it('should count Compare group as a single unit', () => {
        const messagesWithCompare = [
          { id: '1', content: 'User message', role: 'user' },
          {
            content: 'Compare message',
            id: '2',
            metadata: { compare: true },
            parentId: '1',
            role: 'user',
          },
          { content: 'Column 1', id: '3', parentId: '2', role: 'assistant' },
          { content: 'Column 2', id: '4', parentId: '2', role: 'assistant' },
        ];

        // historyCount: 1 should keep the entire compare group
        const result = getSlicedMessages(messagesWithCompare, {
          enableHistoryCount: true,
          historyCount: 1,
        });

        expect(result).toHaveLength(3);
        expect(result.map((m: any) => m.id)).toEqual(['2', '3', '4']);
      });

      it('should handle mixed groups correctly', () => {
        const mixedMessages = [
          { id: '1', content: 'User 1', role: 'user' },
          { content: 'Assistant 1', id: '2', parentId: '1', role: 'assistant' },
          { id: '3', content: 'User 2', role: 'user' },
          {
            agentId: 'agent-1',
            content: 'Assistant with tools',
            id: '4',
            parentId: '3',
            role: 'assistant',
            tools: [{ id: '5' }],
          },
          { id: '5', parentId: '4', role: 'tool' },
          {
            agentId: 'agent-1',
            content: 'Final assistant',
            id: '6',
            parentId: '5',
            role: 'assistant',
          },
          { id: '7', content: 'User 3', role: 'user' },
        ];

        // historyCount: 2 should keep:
        // - Group 1: AssistantGroup (ids 4, 5, 6)
        // - Group 2: User 3 (id 7)
        const result = getSlicedMessages(mixedMessages, {
          enableHistoryCount: true,
          historyCount: 2,
        });

        expect(result).toHaveLength(4);
        expect(result.map((m: any) => m.id)).toEqual(['4', '5', '6', '7']);
      });

      it('should group AssistantGroup when tool.id is tool_call_id linked via result_msg_id', () => {
        const messagesWithRealIds = [
          { content: 'Earlier turn', id: 'msg_u1', role: 'user' },
          { content: 'Check Tokyo weather', id: 'msg_u2', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            parentId: 'msg_u2',
            role: 'assistant',
            tools: [
              {
                apiName: 'search',
                arguments: '{}',
                id: 'call_weather_1',
                identifier: 'web',
                result_msg_id: 'msg_t1',
                type: 'default',
              },
            ],
          },
          {
            content: '{"temp":"22C"}',
            id: 'msg_t1',
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_weather_1',
          },
          {
            agentId: 'agent-1',
            content: 'It is 22°C.',
            id: 'msg_a2',
            parentId: 'msg_t1',
            role: 'assistant',
          },
          {
            content: 'What about tomorrow?',
            id: 'msg_u3',
            parentId: 'msg_a2',
            role: 'user',
          },
        ];

        const result = getSlicedMessages(messagesWithRealIds, {
          enableHistoryCount: true,
          historyCount: 2,
        });

        expect(result.map((m: any) => m.id)).toEqual(['msg_a1', 'msg_t1', 'msg_a2', 'msg_u3']);
      });

      it('should group AssistantGroup when tool is linked only via parentId and tool_call_id', () => {
        const messagesWithoutResultMsgId = [
          { content: 'Earlier turn', id: 'msg_u1', role: 'user' },
          { content: 'Check weather', id: 'msg_u2', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            parentId: 'msg_u2',
            role: 'assistant',
            tools: [{ id: 'call_weather_1' }],
          },
          {
            content: '{"temp":"22C"}',
            id: 'msg_t1',
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_weather_1',
          },
          {
            agentId: 'agent-1',
            content: 'It is 22°C.',
            id: 'msg_a2',
            parentId: 'msg_t1',
            role: 'assistant',
          },
          { content: 'Next question', id: 'msg_u3', parentId: 'msg_a2', role: 'user' },
        ];

        const result = getSlicedMessages(messagesWithoutResultMsgId, {
          enableHistoryCount: true,
          historyCount: 2,
        });

        expect(result.map((m: any) => m.id)).toEqual(['msg_a1', 'msg_t1', 'msg_a2', 'msg_u3']);
      });

      it('should group assistant-anchored continuations (siblings of tool rows) across multi-step chains', () => {
        const assistantAnchoredMessages = [
          { content: 'Earlier turn', id: 'msg_u1', role: 'user' },
          { content: 'Run two steps', id: 'msg_u2', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            parentId: 'msg_u2',
            role: 'assistant',
            tools: [
              { id: 'call_1', result_msg_id: 'msg_t1' },
              { id: 'call_2', result_msg_id: 'msg_t2' },
            ],
          },
          {
            content: 'Result 1',
            id: 'msg_t1',
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_1',
          },
          {
            content: 'Result 2',
            id: 'msg_t2',
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_2',
          },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a2',
            parentId: 'msg_a1',
            role: 'assistant',
            tools: [{ id: 'call_3', result_msg_id: 'msg_t3' }],
          },
          {
            content: 'Result 3',
            id: 'msg_t3',
            parentId: 'msg_a2',
            role: 'tool',
            tool_call_id: 'call_3',
          },
          {
            agentId: 'agent-1',
            content: 'All done.',
            id: 'msg_a3',
            parentId: 'msg_a2',
            role: 'assistant',
          },
          { content: 'Follow-up', id: 'msg_u3', parentId: 'msg_a3', role: 'user' },
        ];

        const result = getSlicedMessages(assistantAnchoredMessages, {
          enableHistoryCount: true,
          historyCount: 2,
        });

        expect(result.map((m: any) => m.id)).toEqual([
          'msg_a1',
          'msg_t1',
          'msg_t2',
          'msg_a2',
          'msg_t3',
          'msg_a3',
          'msg_u3',
        ]);
      });

      it('should not absorb assistant-anchored post-task summary when a tool fans out to tasks', () => {
        const fanOutMessages = [
          { content: 'Start tasks', id: 'msg_u1', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            parentId: 'msg_u1',
            role: 'assistant',
            tools: [{ id: 'call_tasks', result_msg_id: 'msg_t1' }],
          },
          {
            content: 'Spawned tasks',
            id: 'msg_t1',
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_tasks',
          },
          { content: 'Task 1', id: 'msg_task_1', parentId: 'msg_t1', role: 'task' },
          { content: 'Task 2', id: 'msg_task_2', parentId: 'msg_t1', role: 'task' },
          {
            agentId: 'agent-1',
            content: 'Summary after tasks',
            id: 'msg_a2',
            parentId: 'msg_a1',
            role: 'assistant',
          },
        ];

        // Groups: user (msg_u1), AssistantGroup (msg_a1, msg_t1), Tasks (msg_t1, msg_task_1, msg_task_2), summary (msg_a2)
        // historyCount: 1 should keep only the post-task summary
        const result = getSlicedMessages(fanOutMessages, {
          enableHistoryCount: true,
          historyCount: 1,
        });

        expect(result.map((m: any) => m.id)).toEqual(['msg_a2']);
      });

      it('should collect resolved tool messages and chains for AgentCouncil members', () => {
        const messagesWithCouncilTools = [
          { content: 'Earlier turn', id: 'msg_u1', role: 'user' },
          {
            content: 'Council broadcast',
            id: 'msg_council_tool',
            metadata: { agentCouncil: true },
            parentId: 'msg_u1',
            role: 'tool',
          },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_m1_a1',
            parentId: 'msg_council_tool',
            role: 'assistant',
            tools: [{ id: 'call_m1', result_msg_id: 'msg_m1_t1' }],
          },
          {
            content: 'Member 1 tool result',
            id: 'msg_m1_t1',
            parentId: 'msg_m1_a1',
            role: 'tool',
            tool_call_id: 'call_m1',
          },
          {
            agentId: 'agent-1',
            content: 'Member 1 final answer',
            id: 'msg_m1_a2',
            parentId: 'msg_m1_t1',
            role: 'assistant',
          },
          {
            agentId: 'agent-2',
            content: 'Member 2 response',
            id: 'msg_m2_a1',
            parentId: 'msg_council_tool',
            role: 'assistant',
          },
        ];

        const result = getSlicedMessages(messagesWithCouncilTools, {
          enableHistoryCount: true,
          historyCount: 1,
        });

        expect(result.map((m: any) => m.id)).toEqual([
          'msg_council_tool',
          'msg_m1_a1',
          'msg_m1_t1',
          'msg_m1_a2',
          'msg_m2_a1',
        ]);
      });
    });
  });

  describe('HistoryTruncateProcessor', () => {
    it('should truncate messages based on configuration', async () => {
      const processor = new HistoryTruncateProcessor({
        enableHistoryCount: true,
        historyCount: 3,
      });

      const context = {
        initialState: {
          messages: [],
          model: 'gpt-4',
          provider: 'openai',
          systemRole: '',
          tools: [],
        },
        messages: [
          { id: '1', content: 'First', role: 'user', createdAt: Date.now(), updatedAt: Date.now() },
          {
            id: '2',
            content: 'Second',
            role: 'assistant',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
          { id: '3', content: 'Third', role: 'user', createdAt: Date.now(), updatedAt: Date.now() },
          {
            id: '4',
            content: 'Fourth',
            role: 'assistant',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
          { id: '5', content: 'Fifth', role: 'user', createdAt: Date.now(), updatedAt: Date.now() },
        ],
        metadata: {
          model: 'gpt-4',
          maxTokens: 4096,
        },
        isAborted: false,
      };

      const result = await processor.process(context);

      expect(result.messages).toHaveLength(3); // 2 + 1 for new user message
      expect(result.messages).toEqual([
        expect.objectContaining({ content: 'Third' }),
        expect.objectContaining({ content: 'Fourth' }),
        expect.objectContaining({ content: 'Fifth' }),
      ]);
      expect(result.metadata.historyTruncated).toBe(2);
      expect(result.metadata.finalMessageCount).toBe(3);
    });

    it('should not truncate when history count is disabled', async () => {
      const processor = new HistoryTruncateProcessor({
        enableHistoryCount: false,
      });

      const context = {
        initialState: {
          messages: [],
          model: 'gpt-4',
          provider: 'openai',
          systemRole: '',
          tools: [],
        },
        messages: [
          { id: '1', content: 'First', role: 'user', createdAt: Date.now(), updatedAt: Date.now() },
          {
            id: '2',
            content: 'Second',
            role: 'assistant',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ],
        metadata: {
          model: 'gpt-4',
          maxTokens: 4096,
        },
        isAborted: false,
      };

      const result = await processor.process(context);

      expect(result.messages).toHaveLength(2);
      expect(result.metadata.historyTruncated).toBe(0);
      expect(result.metadata.finalMessageCount).toBe(2);
    });
  });
});
