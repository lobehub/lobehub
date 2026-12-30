import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentGroupStore } from '@/store/agentGroup';

import { useGroupMentionItems } from './useGroupMentionItems';

const context = vi.hoisted(() => ({ groupId: 'group-1' as string | undefined }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/Conversation', () => ({
  useConversationStore: <T>(selector: (s: { context: typeof context }) => T) =>
    selector({ context }),
}));

type Item = {
  key: string;
  metadata: { id: string; label: string; searchText: string; type: string };
};
const read = () => renderHook(() => useGroupMentionItems()).result.current as unknown as Item[];

beforeEach(() => {
  context.groupId = 'group-1';
  useAgentGroupStore.setState({
    groupMap: {
      'group-1': {
        agents: [
          { id: 'lead', isSupervisor: true, title: 'Supervisor' },
          { id: 'planner', isSupervisor: false, title: '策划' },
          {
            description: 'Reviews copy',
            id: 'named',
            isSupervisor: false,
            name: 'Mia',
            title: '审校',
          },
          { id: 'blank', isSupervisor: false, title: null },
        ],
        id: 'group-1',
        supervisorAgentId: 'lead',
      },
    },
  } as never);
});

describe('useGroupMentionItems', () => {
  it('offers every member of the group except the supervisor', () => {
    expect(
      read().map((item) => [item.metadata.id, item.metadata.label, item.metadata.type]),
    ).toEqual([
      ['planner', '策划', 'member'],
      ['named', 'Mia', 'member'],
      ['blank', 'defaultSession', 'member'],
    ]);
  });

  it('finds a named member by name, role and description', () => {
    expect(read()[1].metadata.searchText).toBe('Mia 审校 Reviews copy');
  });

  it('is an empty list, not undefined, until the group is loaded', () => {
    context.groupId = 'group-2';
    expect(read()).toEqual([]);
  });
});
