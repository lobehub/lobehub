import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { findCompressionCutIndex } from './compressionCutPoint';

/** An assistant step whose recorded output usage makes its token count exact. */
const assistant = (id: string, tokens: number, toolCallIds: string[] = []) =>
  ({
    content: '',
    id,
    metadata: { usage: { totalOutputTokens: tokens } },
    role: 'assistant',
    ...(toolCallIds.length > 0 && {
      tools: toolCallIds.map((callId) => ({
        apiName: 'readFile',
        arguments: '{}',
        id: callId,
        identifier: 'local-system',
        type: 'default',
      })),
    }),
  }) as unknown as UIChatMessage;

const tool = (id: string, toolCallId: string | undefined, parentId: string) =>
  ({
    content: 'ok',
    id,
    parentId,
    role: 'tool',
    ...(toolCallId && { tool_call_id: toolCallId }),
  }) as unknown as UIChatMessage;

const user = (id: string) => ({ content: 'go', id, role: 'user' }) as unknown as UIChatMessage;

describe('findCompressionCutIndex', () => {
  it('keeps the newest whole steps that fit in the budget', () => {
    const rows = [
      user('u1'),
      assistant('a1', 5000, ['c1']),
      tool('t1', 'c1', 'a1'),
      assistant('a2', 5000, ['c2']),
      tool('t2', 'c2', 'a2'),
      assistant('a3', 5000, ['c3']),
      tool('t3', 'c3', 'a3'),
    ];

    // a3+t3 and a2+t2 fit in 12k; adding a1 would exceed it.
    expect(rows[findCompressionCutIndex(rows, 12_000)].id).toBe('a2');
  });

  it('never starts the kept tail between a tool call and its results', () => {
    const rows = [
      user('u1'),
      assistant('a1', 9000, ['c1', 'c2']),
      tool('t1', 'c1', 'a1'),
      tool('t2', 'c2', 'a1'),
      assistant('a2', 1000),
    ];

    // t1/t2 would fit in the budget, but cutting before them orphans their call.
    const cut = findCompressionCutIndex(rows, 2000);
    expect(rows[cut].id).toBe('a2');
    for (const row of rows.slice(cut)) expect(row.role).not.toBe('tool');
  });

  it('matches results to their call by parentId when tool_call_id is missing', () => {
    const rows = [user('u1'), assistant('a1', 9000, ['c1']), tool('t1', undefined, 'a1')];

    expect(findCompressionCutIndex(rows, 2000)).toBe(rows.length);
  });

  it('keeps a result that finished after a later step together with its call', () => {
    const rows = [
      user('u1'),
      assistant('a0', 5000),
      assistant('a1', 1000, ['c1']),
      assistant('a2', 1000),
      // The async result of a1 lands after a2: no cut may separate them.
      tool('t1', 'c1', 'a1'),
    ];

    expect(rows[findCompressionCutIndex(rows, 2500)].id).toBe('a1');
  });

  it('keeps a late result with its own call when a later call reuses its tool_call_id', () => {
    const rows = [
      user('u1'),
      assistant('a1', 5000, ['c1']),
      // The provider reuses `c1` on a later call before a1's result lands.
      assistant('a2', 1000, ['c1']),
      tool('t1', 'c1', 'a1'),
      tool('t2', 'c1', 'a2'),
    ];

    // a2 and both results fit, but cutting at a2 would keep t1 without a1.
    expect(findCompressionCutIndex(rows, 2500)).toBe(rows.length);
  });

  it('can cut at a user turn boundary', () => {
    const rows = [user('u1'), assistant('a1', 30_000), user('u2'), assistant('a2', 1000)];

    expect(rows[findCompressionCutIndex(rows, 5000)].id).toBe('u2');
  });

  it('keeps nothing when the newest step alone exceeds the budget', () => {
    const rows = [user('u1'), assistant('a1', 1000), assistant('a2', 50_000)];

    expect(findCompressionCutIndex(rows, 20_000)).toBe(rows.length);
  });

  it('keeps nothing when the budget is zero', () => {
    const rows = [user('u1'), assistant('a1', 10)];

    expect(findCompressionCutIndex(rows, 0)).toBe(rows.length);
  });

  it('keeps everything when the whole history fits in the budget', () => {
    const rows = [user('u1'), assistant('a1', 100, ['c1']), tool('t1', 'c1', 'a1')];

    expect(findCompressionCutIndex(rows, 20_000)).toBe(0);
  });
});
