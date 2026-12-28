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
    });
  });

  describe('a run whose prompt was never stored', () => {
    const slice = (list: any[], historyCount: number) =>
      getSlicedMessages(list, { enableHistoryCount: true, historyCount }).map(
        (message: any) => message.id ?? 'prompt',
      );
    const prompt = { content: 'do the task', role: 'user' };
    /** An answer as a run holds it before reading it back: provider-shaped calls only. */
    const answer = (id: string, ...callIds: string[]) => ({
      id,
      role: 'assistant',
      ...(callIds.length > 0 && { tool_calls: callIds.map((callId) => ({ id: callId })) }),
    });
    const result = (id: string, callId: string, parentId?: string) => ({
      id,
      parentId,
      role: 'tool',
      tool_call_id: callId,
    });
    /** The same answer as a database row. */
    const row = (id: string, parentId: string, ...callIds: string[]) => ({
      agentId: 'agent-1',
      id,
      parentId,
      role: 'assistant',
      tools: callIds.map((callId) => ({ id: callId })),
    });

    it('counts all steps of the running turn as one', () => {
      const list = [
        { id: 'q1', role: 'user' },
        { id: 'a1', role: 'assistant' },
        prompt,
        answer('s1', 'c1', 'c2'),
        result('t1', 'c1'),
        result('t2', 'c2'),
        answer('s2', 'c3'),
        result('t3', 'c3'),
      ];
      const run = ['s1', 't1', 't2', 's2', 't3'];

      expect(slice(list, 2)).toEqual(['prompt', ...run]);
      expect(slice(list, 3)).toEqual(['a1', 'prompt', ...run]);
      expect(slice(list, 4)).toEqual(['q1', 'a1', 'prompt', ...run]);
    });

    it('counts each stored turn before the prompt as one', () => {
      const list = [
        { id: 'q1', role: 'user' },
        row('a1', 'q1', 'c1'),
        result('t1', 'c1', 'a1'),
        row('a2', 't1'),
        prompt,
      ];

      expect(slice(list, 2)).toEqual(['a1', 't1', 'a2', 'prompt']);
      expect(slice(list, 3)).toEqual(['q1', 'a1', 't1', 'a2', 'prompt']);
    });

    it('starts a new turn after an answer without calls, after another agent and after a user message', () => {
      const list = [
        prompt,
        answer('s1', 'c1'),
        result('t1', 'c1'),
        answer('s2'),
        { ...answer('s3', 'c3'), agentId: 'agent-1' },
        result('t3', 'c3'),
        { ...answer('s4', 'c4'), agentId: 'agent-2' },
        result('t4', 'c4'),
        { id: 'steer', role: 'user' },
        answer('s5', 'c5'),
        result('t5', 'c5'),
      ];

      expect(slice(list, 2)).toEqual(['prompt', 'steer', 's5', 't5']);
      expect(slice(list, 3)).toEqual(['prompt', 's4', 't4', 'steer', 's5', 't5']);
      expect(slice(list, 4)).toEqual(['prompt', 's3', 't3', 's4', 't4', 'steer', 's5', 't5']);
    });

    it('counts the bookkeeping rows under a group tool with that tool', () => {
      const list = [
        { id: 'q1', role: 'user' },
        row('a1', 'q1', 'c1'),
        result('t1', 'c1', 'a1'),
        result('anchor', 'c1:0', 't1'),
        prompt,
      ];

      expect(slice(list, 3)).toEqual(['q1', 'a1', 't1', 'anchor', 'prompt']);
    });

    it('keeps the prompt when newer groups fill the limit, and counts it once the limit reaches it', () => {
      const list = [
        { id: 'q1', role: 'user' },
        { id: 'a1', role: 'assistant' },
        prompt,
        answer('s1', 'c1'),
        result('t1', 'c1'),
        { id: 'steer', role: 'user' },
        answer('s2', 'c2'),
        result('t2', 'c2'),
      ];

      expect(slice(list, 1)).toEqual(['prompt', 's2', 't2']);
      expect(slice(list, 2)).toEqual(['prompt', 'steer', 's2', 't2']);
      expect(slice(list, 4)).toEqual(['prompt', 's1', 't1', 'steer', 's2', 't2']);
      expect(slice(list, 5)).toEqual(['a1', 'prompt', 's1', 't1', 'steer', 's2', 't2']);
    });

    it('leaves the count of a list without such a prompt as it was', () => {
      const list = [
        { id: 'q1', role: 'user' },
        row('a1', 'q1', 'c1'),
        result('t1', 'c1', 'a1'),
        row('a2', 't1'),
      ];

      expect(slice(list, 2)).toEqual(['t1', 'a2']);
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
