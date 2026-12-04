import { INBOX_SESSION_ID } from '@lobechat/const';
import type { SidebarAgentItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { pageWithInbox } from './inboxRow';

const item = (id: string, extra: Partial<SidebarAgentItem> = {}): SidebarAgentItem =>
  ({
    id,
    pinned: false,
    title: id,
    type: 'agent',
    updatedAt: new Date('2026-01-01'),
    ...extra,
  }) as SidebarAgentItem;

const inbox = item('inbox-row', { slug: INBOX_SESSION_ID });

describe('pageWithInbox', () => {
  it('cuts by position and keeps Lobe AI where it sorts when it is inside the page', () => {
    const list = [item('a'), inbox, item('b'), item('c')];
    expect(pageWithInbox(list, 3).map((i) => i.id)).toEqual(['a', 'inbox-row', 'b']);
  });

  it('pulls Lobe AI into the last slot when it would fall outside the page', () => {
    const list = [item('a'), item('b'), item('c'), inbox];
    expect(pageWithInbox(list, 2).map((i) => i.id)).toEqual(['a', 'inbox-row']);
  });

  it('is a plain cut when Lobe AI is absent', () => {
    expect(pageWithInbox([item('a'), item('b'), item('c')], 2).map((i) => i.id)).toEqual([
      'a',
      'b',
    ]);
  });
});
