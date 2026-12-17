// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getPlatformAgentDefinition } from '@/business/server/platformAgents';
import { HomeRepository } from '@/database/repositories/home';

import { homeRouter } from '../home';

vi.mock('@/business/server/platformAgents', () => ({
  getPlatformAgentDefinition: vi.fn(),
  listPlatformAgents: vi.fn(),
}));
vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/repositories/home', () => ({ HomeRepository: vi.fn() }));
vi.mock('@/server/services/home', () => ({ HomeService: vi.fn() }));
vi.mock('@/server/services/ftsSearch', () => ({ createFtsSearchRepo: vi.fn() }));
vi.mock('@/server/services/workspacePermission', () => ({
  getWorkspaceScopedPermissionMatches: vi.fn(),
  hasWorkspaceScopedPermission: vi.fn(),
}));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => ({})) }));

const platformItem = {
  avatar: 'old',
  id: 'agt-1',
  slug: 'platform:advisor',
  title: 'Snapshot',
  type: 'agent',
};
const ownItem = { avatar: 'mine', id: 'agt-2', slug: 'mine', title: 'Mine', type: 'agent' };

describe('homeRouter platform agent overlay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPlatformAgentDefinition).mockResolvedValue({
      avatar: '🧭',
      description: 'Live description',
      systemRole: '',
      title: 'Advisor',
    });
    vi.mocked(HomeRepository).mockImplementation(function () {
      return {
        getSidebarAgentList: vi.fn().mockResolvedValue({
          groups: [{ id: 'g', items: [platformItem], name: 'Folder', sort: 0 }],
          pinned: [ownItem],
          privateGroups: [],
          privatePinned: [],
          privateUngrouped: [],
          ungrouped: [platformItem],
        }),
        searchAgents: vi.fn().mockResolvedValue([platformItem, ownItem]),
      } as never;
    });
  });

  it('shows the definition identity in every sidebar bucket', async () => {
    const list = await homeRouter.createCaller({ userId: 'user-1' } as never).getSidebarAgentList();

    expect(list.groups[0].items[0]).toMatchObject({ avatar: '🧭', title: 'Advisor' });
    expect(list.ungrouped[0]).toMatchObject({ description: 'Live description', title: 'Advisor' });
    expect(list.pinned[0]).toBe(ownItem);
  });

  it('shows the definition identity in search results', async () => {
    const result = await homeRouter
      .createCaller({ userId: 'user-1' } as never)
      .searchAgents({ keyword: 'adv' });

    expect(result[0]).toMatchObject({ title: 'Advisor' });
    expect(result[1]).toBe(ownItem);
  });

  it('keeps the row snapshot when the definition is gone', async () => {
    vi.mocked(getPlatformAgentDefinition).mockResolvedValue(undefined);
    const list = await homeRouter.createCaller({ userId: 'user-1' } as never).getSidebarAgentList();

    expect(list.ungrouped[0]).toMatchObject({ title: 'Snapshot' });
  });
});
