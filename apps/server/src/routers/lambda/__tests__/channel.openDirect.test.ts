// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (importOriginal) => {
  const { authedProcedure } = await import('@/libs/trpc/lambda');
  return { ...(await importOriginal<object>()), wsExternalCompatProcedure: authedProcedure };
});

vi.mock('@/server/featureFlags', () => ({
  getServerFeatureFlagsStateFromRuntimeConfig: vi.fn(async () => ({ enableChannels: true })),
}));

const service = vi.hoisted(() => ({
  openAgent: vi.fn(),
  openDirect: vi.fn(),
}));
vi.mock('@/server/services/channel/ChannelService', () => ({
  ChannelService: vi.fn(function () {
    return service;
  }),
}));

const { channelRouter } = await import('../channel');

describe('channelRouter.openDirect', () => {
  const caller = channelRouter.createCaller({ userId: 'user-1' } as any);

  beforeEach(() => vi.clearAllMocks());

  it("opens a project's main Agent in its project's Channel by default", async () => {
    service.openAgent.mockResolvedValue('chn_project');

    await expect(caller.openDirect({ agentId: 'agt_lead' })).resolves.toEqual({
      data: 'chn_project',
      success: true,
    });
    expect(service.openDirect).not.toHaveBeenCalled();
  });

  // A Messages row for Lobe AI leading a project landed in, and pinned, that project's Channel.
  it('opens the conversation with the Agent itself when asked for it directly', async () => {
    service.openDirect.mockResolvedValue({ channel: { id: 'chn_direct' } });

    await expect(caller.openDirect({ agentId: 'agt_lead', direct: true })).resolves.toEqual({
      data: 'chn_direct',
      success: true,
    });
    expect(service.openDirect).toHaveBeenCalledWith('agt_lead');
    expect(service.openAgent).not.toHaveBeenCalled();
  });

  it('answers null when the direct conversation cannot be opened', async () => {
    service.openDirect.mockResolvedValue(undefined);

    await expect(caller.openDirect({ agentId: 'agt_lead', direct: true })).resolves.toEqual({
      data: null,
      success: true,
    });
  });
});
