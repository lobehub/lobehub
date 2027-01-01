import { describe, expect, it } from 'vitest';

import { selectAncestors } from './copyScope';

const row = (id: string, role: string, parentId: string | null = null) => ({
  id,
  parentId,
  role,
  threadId: null,
});

describe('selectAncestors', () => {
  const rows = [
    row('u0', 'user'),
    row('a0', 'assistant', 'u0'),
    row('a0-old', 'assistant', 'u0'),
    row('t1', 'tool', 'a0'),
    row('t2', 'tool', 'a0'),
    row('a1', 'assistant', 't1'),
    row('u1', 'user', 'a1'),
    row('t3', 'tool', 'a0-old'),
  ];

  it('keeps the parent chain and every result below it, without sibling branches', () => {
    expect([...selectAncestors(rows, 'u1')]).toEqual(['u1', 'a1', 't1', 'a0', 'u0', 't2']);
  });

  it('stops at a parent outside the given rows', () => {
    expect([...selectAncestors([row('u1', 'user', 'foreign')], 'u1')]).toEqual(['u1']);
  });

  it('ends on a cycle', () => {
    expect([...selectAncestors([row('a', 'user', 'b'), row('b', 'assistant', 'a')], 'a')]).toEqual([
      'a',
      'b',
    ]);
  });

  it('selects nothing for an unknown message', () => {
    expect(selectAncestors(rows, 'missing').size).toBe(0);
  });
});
