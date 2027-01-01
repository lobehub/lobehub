import type * as LobechatConstModule from '@lobechat/const';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createClaudeCodeQuotaReader } from './claudeCodeQuotaReader';
import {
  claudeSnapshot,
  isolateQuotaReplica,
  liveSessionReading,
  persistedAccount,
  persistedSessionReading,
} from './testUtils';

const mockService = vi.hoisted(() => ({
  getClaudeCodeQuota: vi.fn(),
  listClaudeCodeAccounts: vi.fn(async () => [] as unknown[]),
  resolveClaudeCodeAccount: vi.fn(),
}));

const { mockLambdaClaudeQuota } = vi.hoisted(() => ({
  mockLambdaClaudeQuota: vi.fn(),
}));

const mockQuotaService = vi.hoisted(() => ({
  getDeviceAccount: vi.fn(async (): Promise<{ accountId: string | null }> => ({ accountId: null })),
  getLatestReadings: vi.fn(async (_accountId?: string, _scope?: unknown): Promise<unknown[]> => []),
  ingestClaudeSnapshot: vi.fn(async () => undefined),
  listAccounts: vi.fn(async (): Promise<unknown[]> => []),
  listBindings: vi.fn(async (): Promise<unknown[]> => []),
  resolveReadableAccount: vi.fn(async (): Promise<unknown> => null),
}));

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<typeof LobechatConstModule>()),
  isDesktop: true,
}));

vi.mock('@/services/electron/heterogeneousAgent', () => ({
  heterogeneousAgentService: mockService,
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    device: {
      getClaudeCodeQuota: { query: mockLambdaClaudeQuota },
    },
  },
}));

vi.mock('@/services/agentQuota', () => ({ agentQuotaService: mockQuotaService }));

beforeEach(() => {
  isolateQuotaReplica();
  mockService.getClaudeCodeQuota.mockReset();
  mockService.resolveClaudeCodeAccount.mockReset();
  mockLambdaClaudeQuota.mockReset();
  mockQuotaService.getLatestReadings.mockResolvedValue([]);
  mockQuotaService.ingestClaudeSnapshot.mockClear();
  mockQuotaService.listAccounts.mockClear().mockResolvedValue([]);
  mockQuotaService.listBindings.mockClear().mockResolvedValue([]);
  mockQuotaService.getDeviceAccount.mockClear().mockResolvedValue({ accountId: null });
  mockQuotaService.resolveReadableAccount.mockClear().mockResolvedValue(null);
});

describe('createClaudeCodeQuotaReader', () => {
  // Regression: a shared device signed into a teammate's private workspace
  // account returns a valid live snapshot whose externalAccountId is absent
  // from listAccounts(). Falling back to pinnedId / claude[0] after ingest
  // painted the caller's own account and discarded the device's live quota.
  it('returns the remote device live snapshot when its account is not visible in listAccounts', async () => {
    const now = Date.now();
    mockQuotaService.listAccounts.mockResolvedValue([
      {
        ...persistedAccount(now),
        displayName: 'Caller',
        externalAccountId: 'ext-caller',
        id: 'acc-caller',
      },
    ]);
    mockQuotaService.getLatestReadings.mockResolvedValue([
      { ...persistedSessionReading(now), limitType: 'weekly_all', utilization: 100 },
    ]);
    mockLambdaClaudeQuota.mockResolvedValue(
      claudeSnapshot({
        identity: { displayName: 'Teammate', externalAccountId: 'ext-private', planTier: 'max' },
        readings: [
          {
            capturedAt: now,
            isActive: true,
            limitType: 'weekly_all',
            resetsAt: null,
            scopeKey: '',
            utilization: 12,
          },
        ],
        weekly: { resetsAt: null, usedPercent: 12, windowMinutes: 10_080 },
      }),
    );

    const readQuota = createClaudeCodeQuotaReader({
      agentId: 'agent-1',
      deviceId: 'shared-device',
      rpcEnabled: true,
      trustedDeviceAccounts: new Map(),
    });

    const result = await readQuota();

    expect(result.status).toBe('ok');
    expect(result.identity?.displayName).toBe('Teammate');
    expect(result.identity?.externalAccountId).toBe('ext-private');
    expect(result.weekly?.usedPercent).toBe(12);
  });

  it('does not fall back to a pinned account when the remote device account is invisible', async () => {
    const now = Date.now();
    mockQuotaService.listAccounts.mockResolvedValue([
      {
        ...persistedAccount(now),
        displayName: 'Pinned',
        externalAccountId: 'ext-pinned',
        id: 'acc-pinned',
      },
    ]);
    mockQuotaService.listBindings.mockResolvedValue([
      { accountId: 'acc-pinned', agentId: 'agent-1', enabled: true, id: 'b1', role: 'pinned' },
    ]);
    mockQuotaService.getLatestReadings.mockResolvedValue([
      { ...persistedSessionReading(now), limitType: 'weekly_all', utilization: 100 },
    ]);
    mockLambdaClaudeQuota.mockResolvedValue(
      claudeSnapshot({
        identity: { displayName: 'Teammate', externalAccountId: 'ext-private', planTier: 'max' },
        readings: [
          {
            capturedAt: now,
            isActive: true,
            limitType: 'weekly_all',
            resetsAt: null,
            scopeKey: '',
            utilization: 25,
          },
        ],
        weekly: { resetsAt: null, usedPercent: 25, windowMinutes: 10_080 },
      }),
    );

    const readQuota = createClaudeCodeQuotaReader({
      agentId: 'agent-1',
      deviceId: 'shared-device',
      rpcEnabled: true,
      trustedDeviceAccounts: new Map(),
    });

    const result = await readQuota();

    expect(result.identity?.displayName).toBe('Teammate');
    expect(result.weekly?.usedPercent).toBe(25);
  });

  it('does not match an account with undefined externalAccountId on a cold remote device load', async () => {
    const now = Date.now();
    mockQuotaService.listAccounts.mockResolvedValue([
      {
        ...persistedAccount(now),
        displayName: 'Anonymous',
        externalAccountId: undefined,
        id: 'acc-anon',
      },
    ]);
    mockQuotaService.getLatestReadings.mockResolvedValue([
      { ...persistedSessionReading(now), utilization: 95 },
    ]);
    mockLambdaClaudeQuota.mockResolvedValue(
      claudeSnapshot({
        identity: { displayName: 'Remote', externalAccountId: 'ext-remote', planTier: 'pro' },
        readings: [{ ...liveSessionReading(now), utilization: 15 }],
        session: { resetsAt: null, usedPercent: 15, windowMinutes: 300 },
      }),
    );

    const onInterim = vi.fn();
    const readQuota = createClaudeCodeQuotaReader({
      agentId: 'agent-1',
      deviceId: 'remote-device',
      rpcEnabled: true,
      trustedDeviceAccounts: new Map(),
    });

    const result = await readQuota({ onInterim });

    expect(onInterim).not.toHaveBeenCalled();
    expect(result.identity?.displayName).toBe('Remote');
    expect(result.session?.usedPercent).toBe(15);
  });

  it('reads persisted server readings via device/agent scope when a shared device is offline and its account is private', async () => {
    const now = Date.now();
    mockQuotaService.listAccounts.mockResolvedValue([]);
    mockQuotaService.resolveReadableAccount.mockResolvedValue({
      displayName: 'Teammate',
      externalAccountId: 'ext-private',
      id: 'acc-private',
      planTier: 'max',
      provider: 'claude-code',
      rateLimitTier: null,
      updatedAt: new Date(now - 60_000),
    });
    mockQuotaService.getLatestReadings.mockResolvedValue([
      { ...persistedSessionReading(now - 60_000), limitType: 'weekly_all', utilization: 33 },
    ]);

    const readQuota = createClaudeCodeQuotaReader({
      agentId: 'agent-1',
      deviceId: 'shared-device',
      rpcEnabled: false,
      trustedDeviceAccounts: new Map(),
    });

    const result = await readQuota();

    expect(mockLambdaClaudeQuota).not.toHaveBeenCalled();
    expect(mockQuotaService.resolveReadableAccount).toHaveBeenCalledWith({
      agentId: 'agent-1',
      deviceId: 'shared-device',
      externalAccountId: undefined,
      provider: 'claude-code',
    });
    expect(mockQuotaService.getLatestReadings).toHaveBeenCalledWith('acc-private', {
      agentId: 'agent-1',
      deviceId: 'shared-device',
    });
    expect(result.status).toBe('ok');
    expect(result.identity?.displayName).toBe('Teammate');
    expect(result.weekly?.usedPercent).toBe(33);
  });
});
