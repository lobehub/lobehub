// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as lambdaTrpc from '@/libs/trpc/lambda';

const mocks = vi.hoisted(() => ({
  ctx: {
    device: { userId: 'owner-1', visibility: 'public' } as
      { userId: string; visibility: 'private' | 'public' } | undefined,
    role: 'viewer' as string | undefined,
    workspaceId: 'ws-1' as string | undefined,
  },
  gateway: {
    addGitWorktree: vi.fn(),
    antigravityQuota: vi.fn(),
    checkoutGitBranch: vi.fn(),
    claudeCodeQuota: vi.fn(),
    deleteGitBranch: vi.fn(),
    executeToolCall: vi.fn(),
    listHeterogeneousAgentModels: vi.fn(),
    pullGitBranch: vi.fn(),
    pushGitBranch: vi.fn(),
    queryDeviceSystemInfo: vi.fn(),
    removeGitWorktree: vi.fn(),
    renameGitBranch: vi.fn(),
    revertGitFile: vi.fn(),
  },
  resolveQuota: vi.fn(),
}));

vi.mock('@/business/server/deviceClaudeCodeQuota', () => ({
  resolveDeviceClaudeCodeQuota: mocks.resolveQuota,
}));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRoleWhenScoped: () => mod.trpc.middleware(async (opts: any) => opts.next()),
  };
});
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: mocks.gateway,
  isPathWithinRoot: () => true,
}));
vi.mock('@/server/services/worktreeCleanup', () => ({ WorktreeCleanupService: class {} }));
vi.mock('@/database/models/topic', () => ({ TopicModel: class {} }));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {},
  ManagedDeviceRegistrationConflictError: class extends Error {},
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('./procedures', async () => {
  const { publicProcedure } = await vi.importActual<typeof lambdaTrpc>('@/libs/trpc/lambda');
  return {
    deviceProcedure: publicProcedure.use((opts) =>
      opts.next({
        ctx: {
          deviceModel: { findWorkspaceDeviceById: async () => mocks.ctx.device },
          userId: 'user-1',
          workspaceId: mocks.ctx.workspaceId,
          workspaceRole: mocks.ctx.role,
        },
      }),
    ),
  };
});

const { agentsRouter } = await import('./agents');
const { gitRouter } = await import('./git');

const agents = () => (agentsRouter as any).createCaller({});
const git = () => (gitRouter as any).createCaller({});

const deviceId = 'dev-1';
const repo = { deviceId, path: '/repo' };

const agentCalls: [string, () => Promise<unknown>][] = [
  ['checkCapability', () => agents().checkCapability({ deviceId, platform: 'openclaw' })],
  ['scanAgents', () => agents().scanAgents({ deviceId })],
  ['getAntigravityQuota', () => agents().getAntigravityQuota({ command: 'x', deviceId })],
  ['getClaudeCodeQuota', () => agents().getClaudeCodeQuota({ deviceId, env: { A: '1' } })],
  [
    'listHeterogeneousAgentModels',
    () =>
      agents().listHeterogeneousAgentModels({
        args: ['-c', 'x'],
        command: '/bin/sh',
        cwd: '/tmp',
        deviceId,
        env: { A: '1' },
        type: 'codex',
      }),
  ],
  ['getAgentProfile', () => agents().getAgentProfile({ deviceId, platform: 'openclaw' })],
];

const gitCalls: [string, () => Promise<unknown>][] = [
  ['checkoutGitBranch', () => git().checkoutGitBranch({ ...repo, branch: 'b' })],
  ['renameGitBranch', () => git().renameGitBranch({ ...repo, from: 'a', to: 'b' })],
  ['deleteGitBranch', () => git().deleteGitBranch({ ...repo, branch: 'b' })],
  ['removeGitWorktree', () => git().removeGitWorktree({ ...repo, worktreePath: '/wt' })],
  ['addGitWorktree', () => git().addGitWorktree({ ...repo, branch: 'b' })],
  ['pullGitBranch', () => git().pullGitBranch(repo)],
  ['pushGitBranch', () => git().pushGitBranch(repo)],
  ['revertGitFile', () => git().revertGitFile({ ...repo, filePath: 'a.ts' })],
];

const allGatewayMocks = () => Object.values(mocks.gateway);

describe('device agent probes and git writes on a workspace device', () => {
  beforeEach(() => {
    mocks.ctx.device = { userId: 'owner-1', visibility: 'public' };
    mocks.ctx.role = 'viewer';
    mocks.ctx.workspaceId = 'ws-1';
    for (const fn of allGatewayMocks()) fn.mockReset().mockResolvedValue(undefined);
    mocks.gateway.executeToolCall.mockResolvedValue({ content: '{}', success: true });
    mocks.resolveQuota.mockReset().mockResolvedValue(undefined);
  });

  it.each([...agentCalls, ...gitCalls])(
    '%s refuses a viewer on a public device before reaching it',
    async (_name, call) => {
      await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      for (const fn of allGatewayMocks()) expect(fn).not.toHaveBeenCalled();
    },
  );

  it.each([...agentCalls, ...gitCalls])(
    '%s lets a member use a public device',
    async (_n, call) => {
      mocks.ctx.role = 'member';
      await expect(call()).resolves.not.toThrow();
    },
  );

  it.each([...agentCalls, ...gitCalls])(
    '%s keeps another member off a private device',
    async (_n, call) => {
      mocks.ctx.role = 'member';
      mocks.ctx.device = { userId: 'owner-1', visibility: 'private' };
      await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    },
  );

  it.each([...agentCalls, ...gitCalls])('%s is unchanged outside a workspace', async (_n, call) => {
    mocks.ctx.workspaceId = undefined;
    mocks.ctx.role = undefined;
    await expect(call()).resolves.not.toThrow();
  });

  it('still probes the caller’s own device in the personal scope', async () => {
    await expect(
      agents().checkCapability({ deviceId, platform: 'openclaw', scope: 'personal' }),
    ).resolves.toEqual({});
    expect(mocks.gateway.executeToolCall).toHaveBeenCalledOnce();
  });

  it('answers a deployment-held Claude Code quota without operating the device', async () => {
    mocks.resolveQuota.mockResolvedValue({ status: 'ok', via: 'deployment' });
    await expect(agents().getClaudeCodeQuota({ deviceId })).resolves.toEqual({
      status: 'ok',
      via: 'deployment',
    });
    expect(mocks.gateway.claudeCodeQuota).not.toHaveBeenCalled();
  });
});
