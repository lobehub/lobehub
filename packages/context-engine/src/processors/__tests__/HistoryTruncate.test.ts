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

      it('should resolve tool messages via result_msg_id when tool.id is a tool_call_id', () => {
        const messages = [
          { content: 'User 1', id: 'msg_u1', role: 'user' },
          { content: 'Check weather', id: 'msg_u2', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            parentId: 'msg_u2',
            role: 'assistant',
            tools: [{ id: 'call_weather_1', result_msg_id: 'msg_t1' }],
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
            content: 'It is 22C.',
            id: 'msg_a2',
            parentId: 'msg_t1',
            role: 'assistant',
          },
          { content: 'What about tomorrow?', id: 'msg_u3', parentId: 'msg_a2', role: 'user' },
        ];

        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 2,
        });

        expect(result.map((m: any) => m.id)).toEqual(['msg_a1', 'msg_t1', 'msg_a2', 'msg_u3']);
      });

      it('should resolve tool messages via parentId + tool_call_id when result_msg_id is absent', () => {
        const messages = [
          { content: 'User 1', id: 'msg_u1', role: 'user' },
          { content: 'User 2', id: 'msg_u2', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            parentId: 'msg_u2',
            role: 'assistant',
            tools: [{ id: 'call_search_1' }],
          },
          {
            content: 'result',
            id: 'msg_t1',
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_search_1',
          },
          {
            agentId: 'agent-1',
            content: 'Done',
            id: 'msg_a2',
            parentId: 'msg_t1',
            role: 'assistant',
          },
        ];

        // Previously historyCount: 2 kept only [msg_t1, msg_a2] (orphaned tool message).
        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 2,
        });

        expect(result.map((m: any) => m.id)).toEqual(['msg_u2', 'msg_a1', 'msg_t1', 'msg_a2']);
      });

      it('should group assistant-anchored continuations and multi-step tool chains', () => {
        const messages = [
          { content: 'User 1', id: 'msg_u1', role: 'user' },
          { content: 'User 2', id: 'msg_u2', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            parentId: 'msg_u2',
            role: 'assistant',
            tools: [{ id: 'call_1', result_msg_id: 'msg_t1' }],
          },
          {
            content: 'step 1',
            id: 'msg_t1',
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_1',
          },
          // Modern runtime anchors the next assistant directly to the previous assistant.
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a2',
            parentId: 'msg_a1',
            role: 'assistant',
            tools: [{ id: 'call_2', result_msg_id: 'msg_t2' }],
          },
          {
            content: 'step 2',
            id: 'msg_t2',
            parentId: 'msg_a2',
            role: 'tool',
            tool_call_id: 'call_2',
          },
          {
            agentId: 'agent-1',
            content: 'Final answer',
            id: 'msg_a3',
            parentId: 'msg_a2',
            role: 'assistant',
          },
          { content: 'User 3', id: 'msg_u3', parentId: 'msg_a3', role: 'user' },
        ];

        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 2,
        });

        expect(result.map((m: any) => m.id)).toEqual([
          'msg_a1',
          'msg_t1',
          'msg_a2',
          'msg_t2',
          'msg_a3',
          'msg_u3',
        ]);
      });

      it('should not cross-link reused tool_call_ids across separate turns', () => {
        const messages = [
          { content: 'Turn 1', id: 'u1', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'a1',
            parentId: 'u1',
            role: 'assistant',
            tools: [{ id: 'call_0' }],
          },
          { content: 'r1', id: 't1', parentId: 'a1', role: 'tool', tool_call_id: 'call_0' },
          { agentId: 'agent-1', content: 'ans1', id: 'a2', parentId: 't1', role: 'assistant' },
          { content: 'Turn 2', id: 'u2', parentId: 'a2', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'a3',
            parentId: 'u2',
            role: 'assistant',
            tools: [{ id: 'call_0' }],
          },
          { content: 'r2', id: 't2', parentId: 'a3', role: 'tool', tool_call_id: 'call_0' },
          { agentId: 'agent-1', content: 'ans2', id: 'a4', parentId: 't2', role: 'assistant' },
        ];

        // historyCount: 2 should keep Turn 2 (u2) and its AssistantGroup (a3, t2, a4) only.
        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 2,
        });

        expect(result.map((m: any) => m.id)).toEqual(['u2', 'a3', 't2', 'a4']);
      });

      it('should collect tool rows initiated by AgentCouncil members', () => {
        const messages = [
          { content: 'User 1', id: 'u1', role: 'user' },
          {
            agentId: 'supervisor',
            content: '',
            id: 'supervisor_a1',
            parentId: 'u1',
            role: 'assistant',
            tools: [{ id: 'call_broadcast_1', result_msg_id: 'council_tool' }],
          },
          {
            content: 'Council broadcast',
            id: 'council_tool',
            metadata: { agentCouncil: true },
            parentId: 'supervisor_a1',
            role: 'tool',
            tool_call_id: 'call_broadcast_1',
          },
          {
            agentId: 'agent-1',
            content: '',
            id: 'member_a1',
            parentId: 'council_tool',
            role: 'assistant',
            tools: [{ id: 'call_member_1', result_msg_id: 'member_t1' }],
          },
          {
            content: 'member tool result',
            id: 'member_t1',
            parentId: 'member_a1',
            role: 'tool',
            tool_call_id: 'call_member_1',
          },
          {
            agentId: 'agent-1',
            content: 'Agent 1 final',
            id: 'member_a2',
            parentId: 'member_t1',
            role: 'assistant',
          },
          {
            agentId: 'agent-2',
            content: 'Agent 2 final',
            id: 'member_b1',
            parentId: 'council_tool',
            role: 'assistant',
          },
        ];

        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 1,
        });

        expect(result.map((m: any) => m.id)).toEqual([
          'supervisor_a1',
          'council_tool',
          'member_a1',
          'member_t1',
          'member_a2',
          'member_b1',
        ]);
      });

      it('should preserve AgentCouncil grouping when initiated by a supervisor assistant', () => {
        // Mirrors packages/conversation-flow/src/__tests__/fixtures/inputs/agentCouncil/simple.json
        const messages = [
          { content: 'Discuss microservices', id: 'msg-user-1', parentId: null, role: 'user' },
          {
            agentId: 'supervisor',
            content: '',
            id: 'msg-supervisor-1',
            parentId: 'msg-user-1',
            role: 'assistant',
            tools: [{ id: 'call_broadcast_1' }],
          },
          {
            content: 'Broadcasting to 3 agents...',
            id: 'msg-broadcast-tool-1',
            metadata: { agentCouncil: true },
            parentId: 'msg-supervisor-1',
            role: 'tool',
            tool_call_id: 'call_broadcast_1',
          },
          {
            agentId: 'agent-backend',
            content: 'Backend view',
            id: 'msg-agent-backend-1',
            parentId: 'msg-broadcast-tool-1',
            role: 'assistant',
          },
          {
            agentId: 'agent-devops',
            content: 'DevOps view',
            id: 'msg-agent-devops-1',
            parentId: 'msg-broadcast-tool-1',
            role: 'assistant',
          },
          {
            agentId: 'agent-architect',
            content: 'Architect view',
            id: 'msg-agent-architect-1',
            parentId: 'msg-broadcast-tool-1',
            role: 'assistant',
          },
        ];

        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 1,
        });

        expect(result.map((m: any) => m.id)).toEqual([
          'msg-supervisor-1',
          'msg-broadcast-tool-1',
          'msg-agent-backend-1',
          'msg-agent-devops-1',
          'msg-agent-architect-1',
        ]);
      });

      it('should preserve assistant-parented AgentCouncil members and barrier anchors as one unit', () => {
        const messages = [
          { content: 'Discuss microservices', id: 'msg-user-1', parentId: null, role: 'user' },
          {
            agentId: 'supervisor',
            content: '',
            id: 'msg-supervisor-1',
            parentId: 'msg-user-1',
            role: 'assistant',
            tools: [{ id: 'call_broadcast_1' }],
          },
          {
            content: 'Broadcasting to 2 agents...',
            id: 'msg-broadcast-tool-1',
            metadata: { agentCouncil: true },
            parentId: 'msg-supervisor-1',
            role: 'tool',
            tool_call_id: 'call_broadcast_1',
          },
          {
            content: '',
            id: 'msg-anchor-m0',
            parentId: 'msg-broadcast-tool-1',
            role: 'tool',
            tool_call_id: 'call_broadcast_1::m0',
          },
          {
            content: '',
            id: 'msg-anchor-m1',
            parentId: 'msg-broadcast-tool-1',
            role: 'tool',
            tool_call_id: 'call_broadcast_1::m1',
          },
          {
            agentId: 'agent-backend',
            content: 'Backend view',
            id: 'msg-agent-backend-1',
            parentId: 'msg-supervisor-1',
            role: 'assistant',
          },
          {
            agentId: 'agent-devops',
            content: 'DevOps view',
            id: 'msg-agent-devops-1',
            parentId: 'msg-supervisor-1',
            role: 'assistant',
          },
        ];

        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 1,
        });

        expect(result.map((m: any) => m.id)).toEqual([
          'msg-supervisor-1',
          'msg-broadcast-tool-1',
          'msg-anchor-m0',
          'msg-anchor-m1',
          'msg-agent-backend-1',
          'msg-agent-devops-1',
        ]);
      });

      it('should keep supervisor post-council summary as a separate unit after the council group', () => {
        const messages = [
          { content: 'Discuss', id: 'msg-user-1', parentId: null, role: 'user' },
          {
            agentId: 'supervisor',
            content: '',
            id: 'msg-supervisor-1',
            parentId: 'msg-user-1',
            role: 'assistant',
            tools: [{ id: 'call_broadcast_1' }],
          },
          {
            content: 'Broadcasting...',
            id: 'msg-broadcast-tool-1',
            metadata: { agentCouncil: true },
            parentId: 'msg-supervisor-1',
            role: 'tool',
            tool_call_id: 'call_broadcast_1',
          },
          {
            agentId: 'agent-backend',
            content: 'Backend view',
            id: 'msg-agent-backend-1',
            parentId: 'msg-broadcast-tool-1',
            role: 'assistant',
          },
          {
            agentId: 'agent-devops',
            content: 'DevOps view',
            id: 'msg-agent-devops-1',
            parentId: 'msg-broadcast-tool-1',
            role: 'assistant',
          },
          {
            agentId: 'supervisor',
            content: 'Final summary',
            id: 'msg-supervisor-summary',
            parentId: 'msg-agent-devops-1',
            role: 'assistant',
          },
        ];

        const lastOne = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 1,
        });
        expect(lastOne.map((m: any) => m.id)).toEqual(['msg-supervisor-summary']);

        const lastTwo = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 2,
        });
        expect(lastTwo.map((m: any) => m.id)).toEqual([
          'msg-supervisor-1',
          'msg-broadcast-tool-1',
          'msg-agent-backend-1',
          'msg-agent-devops-1',
          'msg-supervisor-summary',
        ]);
      });

      it('should resolve activeBranchIndex for regenerated assistant-anchored continuations', () => {
        const messages = [
          { content: 'User 1', id: 'msg_u1', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            metadata: { activeBranchIndex: 1 },
            parentId: 'msg_u1',
            role: 'assistant',
            tools: [{ id: 'call_1', result_msg_id: 'msg_t1' }],
          },
          {
            content: 'tool output',
            id: 'msg_t1',
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_1',
          },
          {
            agentId: 'agent-1',
            content: 'Old answer',
            id: 'msg_a2_old',
            parentId: 'msg_a1',
            role: 'assistant',
          },
          {
            agentId: 'agent-1',
            content: 'Regenerated answer',
            id: 'msg_a2_new',
            parentId: 'msg_a1',
            role: 'assistant',
          },
        ];

        const lastOne = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 1,
        });
        expect(lastOne.map((m: any) => m.id)).toEqual(['msg_a1', 'msg_t1', 'msg_a2_new']);

        // Inactive sibling must not consume a history slot or leak into the retained window
        const lastTwo = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 2,
        });
        expect(lastTwo.map((m: any) => m.id)).toEqual(['msg_u1', 'msg_a1', 'msg_t1', 'msg_a2_new']);
      });

      it('should respect activeBranchIndex selecting an earlier continuation and exclude newer inactive subtrees', () => {
        const messages = [
          { content: 'User 1', id: 'msg_u1', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            metadata: { activeBranchIndex: 0 },
            parentId: 'msg_u1',
            role: 'assistant',
            tools: [{ id: 'call_1', result_msg_id: 'msg_t1' }],
          },
          {
            content: 'tool output',
            id: 'msg_t1',
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_1',
          },
          {
            agentId: 'agent-1',
            content: 'Selected original answer',
            id: 'msg_a2_old',
            parentId: 'msg_a1',
            role: 'assistant',
          },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a2_new',
            parentId: 'msg_a1',
            role: 'assistant',
            tools: [{ id: 'call_2', result_msg_id: 'msg_t2_new' }],
          },
          {
            content: 'inactive branch tool',
            id: 'msg_t2_new',
            parentId: 'msg_a2_new',
            role: 'tool',
            tool_call_id: 'call_2',
          },
          {
            agentId: 'agent-1',
            content: 'Inactive branch answer',
            id: 'msg_a3_new',
            parentId: 'msg_a2_new',
            role: 'assistant',
          },
        ];

        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 1,
        });
        expect(result.map((m: any) => m.id)).toEqual(['msg_a1', 'msg_t1', 'msg_a2_old']);
      });

      it('should resolve activeBranchIndex for regenerated tool-anchored continuations', () => {
        const messages = [
          { content: 'User 1', id: 'msg_u1', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            parentId: 'msg_u1',
            role: 'assistant',
            tools: [{ id: 'call_1', result_msg_id: 'msg_t1' }],
          },
          {
            content: 'tool output',
            id: 'msg_t1',
            metadata: { activeBranchIndex: 1 },
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_1',
          },
          {
            agentId: 'agent-1',
            content: 'Old answer',
            id: 'msg_a2_old',
            parentId: 'msg_t1',
            role: 'assistant',
          },
          {
            agentId: 'agent-1',
            content: 'Regenerated answer',
            id: 'msg_a2_new',
            parentId: 'msg_t1',
            role: 'assistant',
          },
        ];

        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 1,
        });
        expect(result.map((m: any) => m.id)).toEqual(['msg_a1', 'msg_t1', 'msg_a2_new']);
      });

      it('should exclude existing continuations when activeBranchIndex points to a pending optimistic branch', () => {
        const messages = [
          { content: 'User 1', id: 'msg_u1', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'msg_a1',
            metadata: { activeBranchIndex: 2 },
            parentId: 'msg_u1',
            role: 'assistant',
            tools: [{ id: 'call_1', result_msg_id: 'msg_t1' }],
          },
          {
            content: 'tool output',
            id: 'msg_t1',
            parentId: 'msg_a1',
            role: 'tool',
            tool_call_id: 'call_1',
          },
          {
            agentId: 'agent-1',
            content: 'Old answer 1',
            id: 'msg_a2_old',
            parentId: 'msg_a1',
            role: 'assistant',
          },
          {
            agentId: 'agent-1',
            content: 'Old answer 2',
            id: 'msg_a2_new',
            parentId: 'msg_a1',
            role: 'assistant',
          },
        ];

        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 1,
        });
        expect(result.map((m: any) => m.id)).toEqual(['msg_a1', 'msg_t1']);
      });

      it('should terminate safely on cyclic assistant/tool parent links', () => {
        const messages = [
          { content: 'User 1', id: 'u1', role: 'user' },
          {
            agentId: 'agent-1',
            content: '',
            id: 'a1',
            parentId: 't1',
            role: 'assistant',
            tools: [{ id: 'call_loop', result_msg_id: 't1' }],
          },
          { content: 'res', id: 't1', parentId: 'a1', role: 'tool', tool_call_id: 'call_loop' },
        ];

        const result = getSlicedMessages(messages, {
          enableHistoryCount: true,
          historyCount: 1,
        });

        expect(result.map((m: any) => m.id)).toEqual(['a1', 't1']);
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
