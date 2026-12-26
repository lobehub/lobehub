// @vitest-environment node
import { DEFAULT_AGENT_CONFIG } from '@lobechat/const';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getPersonalAgentDefaults } from '@/business/server/agentDefaults';
import { getWorkspaceAgentDefaults } from '@/business/server/workspaceAgentDefaults';
import { UserModel } from '@/database/models/user';
import { mergeAgentDefaultConfig } from '@/database/utils/agentConfig';
import { parseAgentConfig } from '@/server/globalConfig/parseDefaultAgent';

import { AgentService } from './index';

vi.mock('@/business/server/agentDefaults', () => ({
  getPersonalAgentDefaults: vi.fn(),
}));

vi.mock('@/business/server/workspaceAgentDefaults', () => ({
  getWorkspaceAgentDefaults: vi.fn(),
}));

vi.mock('@/server/globalConfig/parseDefaultAgent', () => ({
  parseAgentConfig: vi.fn(),
}));

vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn(),
}));

describe('AgentService workspace defaults', () => {
  const mockDb = {} as any;
  const mockUserId = 'user-1';
  const mockWorkspaceId = 'ws-1';
  const mockUserModel = {
    getUserSettingsDefaultAgentConfig: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockUserModel.getUserSettingsDefaultAgentConfig.mockResolvedValue({
      config: { model: 'user-preferred-model', provider: 'user-provider' },
    });
    (UserModel as any).mockImplementation(function () {
      return mockUserModel;
    });
    (parseAgentConfig as any).mockReturnValue({ model: 'server-model', provider: 'server' });
    vi.mocked(getPersonalAgentDefaults).mockResolvedValue({
      model: 'personal-account-model',
      provider: 'personal-provider',
    });
    vi.mocked(getWorkspaceAgentDefaults).mockResolvedValue(undefined);
  });

  it('layers workspace defaults above server defaults without inheriting personal defaults', async () => {
    vi.mocked(getWorkspaceAgentDefaults).mockResolvedValueOnce({
      model: 'workspace-default-model',
      provider: 'workspace-provider',
    });
    const service = new AgentService(mockDb, mockUserId, mockWorkspaceId);

    await expect(service.resolveModelSelection({ model: null, provider: null })).resolves.toEqual({
      model: 'workspace-default-model',
      provider: 'workspace-provider',
    });

    expect(getWorkspaceAgentDefaults).toHaveBeenCalledWith(mockWorkspaceId, mockUserId);
    expect(getPersonalAgentDefaults).not.toHaveBeenCalled();
    expect(mockUserModel.getUserSettingsDefaultAgentConfig).not.toHaveBeenCalled();
  });

  it("keeps the agent's own model over workspace defaults", async () => {
    vi.mocked(getWorkspaceAgentDefaults).mockResolvedValueOnce({
      model: 'workspace-default-model',
      provider: 'workspace-provider',
    });
    const service = new AgentService(mockDb, mockUserId, mockWorkspaceId);

    await expect(
      service.resolveModelSelection({ model: 'claude-3-opus', provider: 'anthropic' }),
    ).resolves.toEqual({
      model: 'claude-3-opus',
      provider: 'anthropic',
    });
  });

  it('falls back to server defaults, then hardcoded defaults, when workspace defaults return undefined', async () => {
    const service = new AgentService(mockDb, mockUserId, mockWorkspaceId);

    await expect(service.resolveModelSelection({})).resolves.toEqual({
      model: 'server-model',
      provider: 'server',
    });

    (parseAgentConfig as any).mockReturnValue({});
    await expect(service.resolveModelSelection({})).resolves.toEqual({
      model: DEFAULT_AGENT_CONFIG.model,
      provider: DEFAULT_AGENT_CONFIG.provider,
    });
    expect(getPersonalAgentDefaults).not.toHaveBeenCalled();
  });

  it('ignores personal and account defaults in mergeAgentDefaultConfig when workspaceId is set', () => {
    const merged = mergeAgentDefaultConfig(
      {},
      {
        accountDefault: { model: 'personal-account-model', provider: 'personal-provider' },
        serverDefault: { model: 'server-model', provider: 'server' },
        userDefault: { config: { model: 'user-preferred-model', provider: 'user-provider' } },
        workspaceDefault: { model: 'workspace-default-model', provider: 'workspace-provider' },
        workspaceId: mockWorkspaceId,
      },
    );

    expect(merged.model).toBe('workspace-default-model');
    expect(merged.provider).toBe('workspace-provider');

    const withoutWorkspaceDefault = mergeAgentDefaultConfig(
      {},
      {
        accountDefault: { model: 'personal-account-model', provider: 'personal-provider' },
        userDefault: { config: { model: 'user-preferred-model', provider: 'user-provider' } },
        workspaceId: mockWorkspaceId,
      },
    );

    expect(withoutWorkspaceDefault.model).toBe(DEFAULT_AGENT_CONFIG.model);
    expect(withoutWorkspaceDefault.provider).toBe(DEFAULT_AGENT_CONFIG.provider);
  });
});
