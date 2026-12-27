/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useGroupDropdownMenu } from './useDropdownMenu';

const createAgentMenuItem = vi.hoisted(() => vi.fn(() => ({ key: 'newAgent' })));

vi.mock('@lobehub/ui', () => ({
  Icon: () => null,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => null,
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {},
}));

vi.mock('@/store/home', () => ({
  useHomeStore: (selector: (state: { refreshAgentList: () => void }) => unknown) =>
    selector({ refreshAgentList: vi.fn() }),
}));

vi.mock('../../../../hooks', () => ({
  useCreateMenuItems: () => ({
    createAgentMenuItem,
    createGroupChatMenuItem: () => ({ key: 'newGroupChat' }),
  }),
  useSessionGroupMenuItems: () => ({
    configGroupMenuItem: () => ({ key: 'config' }),
    deleteGroupMenuItem: () => ({ key: 'delete' }),
    renameGroupMenuItem: () => ({ key: 'rename' }),
  }),
}));

vi.mock('../../useSidebarGroupVisibility', () => ({
  useSidebarGroupVisibility: () => ({ setSidebarGroupVisible: vi.fn() }),
}));

const getMenuLayout = (items: ReturnType<typeof useGroupDropdownMenu>) =>
  (items ?? []).flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    if ('type' in item && item.type === 'divider') return ['divider'];
    if ('key' in item && item.key) return [item.key];
    return [];
  });

describe('Category useGroupDropdownMenu', () => {
  it('offers one agent creation entry with the current category context', () => {
    const { result } = renderHook(() =>
      useGroupDropdownMenu({
        anchor: null,
        id: 'group-1',
        isCustomGroup: true,
        name: 'Coding',
        openConfigGroupModal: vi.fn(),
        visibility: 'private',
      }),
    );

    expect(getMenuLayout(result.current)).toEqual([
      'newAgent',
      'newGroupChat',
      'divider',
      'rename',
      'config',
      'hideFromSidebar',
      'divider',
      'delete',
    ]);
    expect(createAgentMenuItem).toHaveBeenCalledWith({
      groupId: 'group-1',
      visibility: 'private',
    });
  });
});
