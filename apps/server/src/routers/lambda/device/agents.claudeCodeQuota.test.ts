// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as lambdaTrpc from '@/libs/trpc/lambda';

const mocks = vi.hoisted(() => ({
  claudeCodeQuota: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock('@/business/server/deviceClaudeCodeQuota', () => ({
  resolveDeviceClaudeCodeQuota: mocks.resolve,
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { claudeCodeQuota: mocks.claudeCodeQuota },
}));
vi.mock('./procedures', async () => {
  const { publicProcedure } = await vi.importActual<typeof lambdaTrpc>('@/libs/trpc/lambda');
  return {
    deviceProcedure: publicProcedure.use((opts) =>
      opts.next({
        ctx: {
          deviceModel: {
            findWorkspaceDeviceById: async () => ({ userId: 'user-1', visibility: 'public' }),
          },
          userId: 'user-1',
          workspaceId: 'ws-1',
          workspaceRole: 'member',
        },
      }),
    ),
  };
});

const { agentsRouter } = await import('./agents');

const caller = () => (agentsRouter as any).createCaller({});

describe('getClaudeCodeQuota', () => {
  beforeEach(() => {
    mocks.claudeCodeQuota.mockReset().mockResolvedValue({ status: 'ok', via: 'device' });
    mocks.resolve.mockReset().mockResolvedValue(undefined);
  });

  it('asks the device when the deployment has no answer of its own', async () => {
    await expect(caller().getClaudeCodeQuota({ deviceId: 'dev-1' })).resolves.toEqual({
      status: 'ok',
      via: 'device',
    });
    expect(mocks.resolve).toHaveBeenCalledWith({
      deviceId: 'dev-1',
      force: undefined,
      userId: 'user-1',
      workspaceId: 'ws-1',
    });
  });

  it('returns the deployment’s answer without asking the device', async () => {
    mocks.resolve.mockResolvedValue({ status: 'ok', via: 'deployment' });
    await expect(caller().getClaudeCodeQuota({ deviceId: 'dev-1', force: true })).resolves.toEqual({
      status: 'ok',
      via: 'deployment',
    });
    expect(mocks.claudeCodeQuota).not.toHaveBeenCalled();
  });
});
