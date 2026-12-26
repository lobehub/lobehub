import type { SidebarAgentItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import type { AgentAuthor } from './buildAuthorMap';
import { groupItemsByAuthor } from './groupByAuthor';

const item = (id: string, userId?: string) =>
  ({
    id,
    pinned: false,
    title: id,
    type: 'agent',
    updatedAt: new Date(),
    userId,
  }) as SidebarAgentItem;

const authors = new Map<string, AgentAuthor>([
  ['u1', { avatar: 'u1.png', name: 'Neko' }],
  ['u2', { avatar: 'u2.png', leftName: 'Canis', name: 'Canis (left)' }],
  ['u3', { avatar: 'u3.png', name: 'Bryan' }],
  ['u4', { avatar: 'u4.png', leftName: 'Bot', name: 'Bot (left)' }],
]);

const shape = (sections: { items: SidebarAgentItem[]; label: string }[]) =>
  sections.map((s) => [s.label, s.items.map((i) => i.id)]);

describe('groupItemsByAuthor', () => {
  it('keeps members who left apart from current ones, each side alphabetical', () => {
    const { current, left } = groupItemsByAuthor(
      [item('a', 'u1'), item('b', 'u2'), item('c', 'u3'), item('d', 'u4'), item('e', 'u2')],
      authors,
      'Unknown',
    );

    expect(shape(current)).toEqual([
      ['Bryan', ['c']],
      ['Neko', ['a']],
    ]);
    // Plain names: the group they sit in already says they left.
    expect(shape(left)).toEqual([
      ['Bot', ['d']],
      ['Canis', ['b', 'e']],
    ]);
  });

  it('has no left sections when every author is still a member', () => {
    expect(groupItemsByAuthor([item('a', 'u1')], authors, 'Unknown').left).toEqual([]);
  });

  it('collects every unresolved author in one bucket among the current ones', () => {
    const { current, left } = groupItemsByAuthor(
      [item('a', 'gone'), item('b'), item('c', 'gone-too')],
      authors,
      'Unknown',
    );

    expect(shape(current)).toEqual([['Unknown', ['a', 'b', 'c']]]);
    expect(left).toEqual([]);
  });
});
