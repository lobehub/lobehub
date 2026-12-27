import { INBOX_SESSION_ID } from '@lobechat/const';
import { describe, expect, it } from 'vitest';

import { buildScopedAgentOptions } from './useScopedAgents';

const makeSidebarItem = (overrides: Record<string, unknown>) =>
  ({
    avatar: null,
    backgroundColor: null,
    id: 'agt_default',
    slug: null,
    title: 'Agent',
    type: 'agent',
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  }) as Parameters<typeof buildScopedAgentOptions>[0]['allAgents'][number];

describe('buildScopedAgentOptions', () => {
  it('orders detected agent first, inbox agent second, and remaining agents after', () => {
    const options = buildScopedAgentOptions({
      allAgents: [
        makeSidebarItem({ id: 'agt_a', title: 'Alpha' }),
        makeSidebarItem({ id: 'agt_detected', title: 'Detected' }),
        makeSidebarItem({ id: 'agt_b', title: 'Beta' }),
      ],
      defaultName: 'Default Agent',
      detectedAgentId: 'agt_detected',
      inboxAgentId: 'agt_inbox',
      inboxAvatar: 'inbox.png',
      inboxTitle: 'Lobe AI',
    });

    expect(options.map((item) => item.id)).toEqual(['agt_detected', 'agt_inbox', 'agt_a', 'agt_b']);
    expect(options[0].isCurrent).toBe(true);
    expect(options[1]).toEqual({
      avatar: 'inbox.png',
      id: 'agt_inbox',
      name: 'Lobe AI',
    });
  });

  it('skips duplicate inbox slugs, non-agent entries, and non-string avatar arrays', () => {
    const options = buildScopedAgentOptions({
      allAgents: [
        makeSidebarItem({ id: 'agt_dup_inbox', slug: INBOX_SESSION_ID, title: 'Dup Inbox' }),
        makeSidebarItem({
          avatar: [{ avatar: 'a.png', background: '#000' }],
          id: 'grp_1',
          title: 'Group One',
          type: 'group',
        }),
        makeSidebarItem({
          avatar: [{ avatar: 'member.png', background: '#111' }],
          backgroundColor: '#222',
          id: 'agt_arr',
          title: 'Array Avatar Agent',
        }),
        makeSidebarItem({
          avatar: 'str.png',
          backgroundColor: '#333',
          id: 'agt_str',
          title: 'String Avatar Agent',
        }),
      ],
      defaultName: 'Default Agent',
      inboxAgentId: 'agt_inbox',
      inboxTitle: 'Lobe AI',
    });

    expect(options).toEqual([
      { avatar: undefined, id: 'agt_inbox', name: 'Lobe AI' },
      { avatar: undefined, backgroundColor: '#222', id: 'agt_arr', name: 'Array Avatar Agent' },
      { avatar: 'str.png', backgroundColor: '#333', id: 'agt_str', name: 'String Avatar Agent' },
    ]);
  });

  it('falls back to detectedAgentMeta and activeAgentMeta when absent from allAgents', () => {
    const options = buildScopedAgentOptions({
      activeAgentId: 'agt_active',
      activeAgentMeta: { avatar: 'active.png', backgroundColor: '#aaa', title: 'Active Meta' },
      allAgents: [makeSidebarItem({ id: 'agt_other', title: 'Other' })],
      defaultName: 'Default Agent',
      detectedAgentId: 'agt_detected',
      detectedAgentMeta: {
        avatar: 'detected.png',
        backgroundColor: '#bbb',
        title: 'Detected Meta',
      },
    });

    expect(options).toEqual([
      {
        avatar: 'detected.png',
        backgroundColor: '#bbb',
        id: 'agt_detected',
        isCurrent: true,
        name: 'Detected Meta',
      },
      { avatar: undefined, backgroundColor: undefined, id: 'agt_other', name: 'Other' },
      { avatar: 'active.png', backgroundColor: '#aaa', id: 'agt_active', name: 'Active Meta' },
    ]);
  });
});
