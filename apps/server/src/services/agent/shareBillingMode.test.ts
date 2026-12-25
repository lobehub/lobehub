// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const mockGetAgentConfigById = vi.fn();
const mockUpdateConfig = vi.fn();
const mockGetShareByAgentId = vi.fn();

vi.mock('@/business/agent-share', () => ({
  AGENT_SHARE_ALLOWED_PROVIDERS: ['lobehub'],
}));
vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn(function () {
    return {
      getAgentConfigById: mockGetAgentConfigById,
      updateConfig: mockUpdateConfig,
    };
  }),
}));
vi.mock('@/database/models/agentShare', () => ({
  AgentShareModel: Object.assign(
    vi.fn(function () {
      return { getByAgentId: mockGetShareByAgentId };
    }),
    {
      lockScopedAgentRow: vi.fn(async () => ({ id: 'agent-1', slug: null, workspaceId: null })),
    },
  ),
}));
vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn(function () {
    return { getUserSettingsDefaultAgentConfig: vi.fn(async () => ({})) };
  }),
}));
vi.mock('@/business/server/agentDefaults', () => ({
  getPersonalAgentDefaults: vi.fn(async () => ({})),
}));
vi.mock('@/business/server/workspaceAgentDefaults', () => ({
  getWorkspaceAgentDefaults: vi.fn(async () => undefined),
}));

const { AgentService } = await import('./index');

describe('AgentService visitor-paid share model guards', () => {
  it('blocks switching a live visitor-paid share to a heterogeneous CLI runtime', async () => {
    mockGetAgentConfigById.mockResolvedValue({
      id: 'agent-1',
      model: 'gpt-5',
      provider: 'lobehub',
    });
    mockGetShareByAgentId.mockResolvedValue({
      id: 'share-1',
      shareConfig: { billingMode: 'visitor' },
      visibility: 'link',
    });

    const mockDb = { transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb(mockDb)) };
    const service = new AgentService(mockDb as never, 'user-1');
    await expect(
      service.updateAgentConfig('agent-1', {
        agencyConfig: { heterogeneousProvider: { command: 'codex', type: 'codex' } },
        model: 'codex',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it('blocks publishing a paused visitor-paid share whose agent uses a local CLI runtime', async () => {
    mockGetAgentConfigById.mockResolvedValue({
      agencyConfig: { heterogeneousProvider: { command: 'claude-code', type: 'claude-code' } },
      id: 'agent-1',
      model: 'claude-code',
    });
    mockGetShareByAgentId.mockResolvedValue({
      id: 'share-1',
      shareConfig: { billingMode: 'visitor' },
      visibility: 'private',
    });

    const mockDb = { transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb(mockDb)) };
    const service = new AgentService(mockDb as never, 'user-1');
    await expect(service.prepareShareModel('agent-1')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });
});
