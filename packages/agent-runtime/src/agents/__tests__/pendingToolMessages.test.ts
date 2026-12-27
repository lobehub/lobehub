import { describe, expect, it } from 'vitest';

import {
  findCurrentTurnPendingToolMessages,
  isFoldedAssistantGroup,
  pendingToolMessagesFromGroup,
} from '../pendingToolMessages';

const tool = (id: string, status?: string, extra: Record<string, unknown> = {}) => ({
  apiName: 'run',
  arguments: '{}',
  id,
  identifier: 'lobe-test',
  intervention: status ? { status } : undefined,
  result: { content: 'done' },
  result_msg_id: `msg_${id}`,
  type: 'builtin',
  ...extra,
});

const group = (id: string, tools: any[][], role = 'assistantGroup') => ({
  children: tools.map((t, i) => ({ id: `${id}_c${i}`, tools: t })),
  id,
  role,
});

describe('isFoldedAssistantGroup', () => {
  it('accepts assistantGroup and supervisor with at least one child carrying tools', () => {
    expect(isFoldedAssistantGroup(group('g', [[tool('a')]]))).toBe(true);
    expect(isFoldedAssistantGroup(group('g', [[tool('a')]], 'supervisor'))).toBe(true);
    expect(isFoldedAssistantGroup(group('g', [[], [tool('a')]]))).toBe(true);
  });

  it('rejects groups without tools, missing children, other roles and nullish input', () => {
    expect(isFoldedAssistantGroup(group('g', [[]]))).toBe(false);
    expect(isFoldedAssistantGroup({ id: 'g', role: 'assistantGroup' })).toBe(false);
    expect(isFoldedAssistantGroup({ ...group('g', [[tool('a')]]), role: 'assistant' })).toBe(false);
    expect(isFoldedAssistantGroup({ role: 'tool' })).toBe(false);
    expect(isFoldedAssistantGroup(undefined)).toBe(false);
    expect(isFoldedAssistantGroup(null)).toBe(false);
  });
});

describe('pendingToolMessagesFromGroup', () => {
  it('keeps only pending tools and normalizes them into tool rows', () => {
    const g = group('g1', [
      [tool('a', 'pending'), tool('b', 'approved')],
      [tool('c', 'rejected'), tool('d', 'pending'), tool('e')],
    ]);

    const result = pendingToolMessagesFromGroup(g);

    expect(result.map((r) => r.tool_call_id)).toEqual(['a', 'd']);
    expect(result[0]).toEqual({
      id: 'msg_a',
      parentId: 'g1',
      plugin: {
        apiName: 'run',
        arguments: '{}',
        id: 'a',
        identifier: 'lobe-test',
        type: 'builtin',
      },
      pluginIntervention: { status: 'pending' },
      role: 'tool',
      tool_call_id: 'a',
    });
  });

  it('strips display-only fields from the plugin payload', () => {
    const [row] = pendingToolMessagesFromGroup(group('g', [[tool('a', 'pending')]]));

    expect(row.plugin).not.toHaveProperty('intervention');
    expect(row.plugin).not.toHaveProperty('result');
    expect(row.plugin).not.toHaveProperty('result_msg_id');
  });

  it('returns an empty list when nothing is pending or children are missing', () => {
    expect(pendingToolMessagesFromGroup(group('g', [[tool('a', 'approved')]]))).toEqual([]);
    expect(pendingToolMessagesFromGroup({ id: 'g' })).toEqual([]);
    expect(pendingToolMessagesFromGroup({ children: [{ id: 'c' }], id: 'g' })).toEqual([]);
  });
});

describe('findCurrentTurnPendingToolMessages', () => {
  it('returns [] for empty or undefined input', () => {
    expect(findCurrentTurnPendingToolMessages(undefined)).toEqual([]);
    expect(findCurrentTurnPendingToolMessages([])).toEqual([]);
  });

  it('returns [] when no assistant turn has emitted tool calls', () => {
    expect(
      findCurrentTurnPendingToolMessages([
        { content: 'hi', id: 'u1', role: 'user' },
        { content: 'hello', id: 'a1', role: 'assistant' },
      ]),
    ).toEqual([]);
  });

  describe('raw shape', () => {
    it('returns pending tool rows whose parentId is the latest tool-calling assistant', () => {
      const pending = {
        id: 't1',
        parentId: 'a1',
        pluginIntervention: { status: 'pending' },
        role: 'tool',
      };
      const approved = {
        id: 't2',
        parentId: 'a1',
        pluginIntervention: { status: 'approved' },
        role: 'tool',
      };
      const noIntervention = { id: 't3', parentId: 'a1', role: 'tool' };

      const result = findCurrentTurnPendingToolMessages([
        { id: 'u1', role: 'user' },
        { id: 'a1', role: 'assistant', tools: [{ id: 'x' }] },
        pending,
        approved,
        noIntervention,
      ]);

      expect(result).toEqual([pending]);
    });

    it('recognizes model-native tool_calls as well as persisted tools', () => {
      const pending = {
        id: 't1',
        parentId: 'a1',
        pluginIntervention: { status: 'pending' },
        role: 'tool',
      };

      expect(
        findCurrentTurnPendingToolMessages([
          { id: 'a1', role: 'assistant', tool_calls: [{ id: 'x' }] },
          pending,
        ]),
      ).toEqual([pending]);
    });

    it('ignores stale pending rows from a previous turn', () => {
      const stale = {
        id: 't0',
        parentId: 'a0',
        pluginIntervention: { status: 'pending' },
        role: 'tool',
      };
      const resolved = {
        id: 't1',
        parentId: 'a1',
        pluginIntervention: { status: 'approved' },
        role: 'tool',
      };

      const result = findCurrentTurnPendingToolMessages([
        { id: 'u0', role: 'user' },
        { id: 'a0', role: 'assistant', tools: [{ id: 'x' }] },
        stale,
        { id: 'u1', role: 'user' },
        { id: 'a1', role: 'assistant', tools: [{ id: 'y' }] },
        resolved,
      ]);

      expect(result).toEqual([]);
    });

    it('skips assistants without tools when locating the current turn', () => {
      const pending = {
        id: 't1',
        parentId: 'a1',
        pluginIntervention: { status: 'pending' },
        role: 'tool',
      };

      const result = findCurrentTurnPendingToolMessages([
        { id: 'a1', role: 'assistant', tools: [{ id: 'x' }] },
        pending,
        { id: 'a2', role: 'assistant', tools: [] },
      ]);

      expect(result).toEqual([pending]);
    });
  });

  describe('parsed shape (folded assistantGroup)', () => {
    it('reads pending tools from the latest folded group', () => {
      const result = findCurrentTurnPendingToolMessages([
        { id: 'u1', role: 'user' },
        group('g1', [[tool('a', 'pending'), tool('b', 'approved')]]),
      ]);

      expect(result.map((r) => r.tool_call_id)).toEqual(['a']);
      expect(result[0].parentId).toBe('g1');
    });

    it('ignores a card an earlier step of the same group left undecided', () => {
      expect(
        findCurrentTurnPendingToolMessages([
          group('g1', [[tool('stale', 'pending')], [tool('a', 'approved')], []]),
        ]),
      ).toEqual([]);
      expect(
        findCurrentTurnPendingToolMessages([
          group('g1', [[tool('stale', 'pending')], [tool('a', 'pending')]]),
        ]).map((r) => r.tool_call_id),
      ).toEqual(['a']);
    });

    it('returns [] when the latest group has every intervention resolved, even if an older group is pending', () => {
      const result = findCurrentTurnPendingToolMessages([
        group('g0', [[tool('old', 'pending')]]),
        { id: 'u1', role: 'user' },
        group('g1', [[tool('a', 'approved'), tool('b', 'rejected')]]),
      ]);

      expect(result).toEqual([]);
    });

    it('supports supervisor groups and trailing non-tool messages', () => {
      const result = findCurrentTurnPendingToolMessages([
        group('g1', [[tool('a', 'pending')]], 'supervisor'),
        { id: 'a2', role: 'assistant', content: 'text only' },
      ]);

      expect(result.map((r) => r.tool_call_id)).toEqual(['a']);
    });

    it('skips groups with no tools and continues to the previous tool-calling turn', () => {
      const result = findCurrentTurnPendingToolMessages([
        group('g1', [[tool('a', 'pending')]]),
        group('g2', [[]]),
      ]);

      expect(result.map((r) => r.tool_call_id)).toEqual(['a']);
    });
  });
});
