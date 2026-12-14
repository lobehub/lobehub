import type { LobeChatDatabase } from '@lobechat/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildRunAccountRecord, recordRunAccount, reportRunAccount } from './runAccountRecord';

const { findById, listAccounts, mergeMetadata } = vi.hoisted(() => ({
  findById: vi.fn(),
  listAccounts: vi.fn(),
  mergeMetadata: vi.fn(),
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    findById = findById;
    mergeMetadata = mergeMetadata;
  },
}));

vi.mock('@/database/models/agentQuota', () => ({
  AgentProviderAccountModel: class {
    list = listAccounts;
  },
}));

const scheduledAt = new Date('2026-12-14T03:30:00.000Z');
const routed = { externalAccountId: 'ext-a' };

describe('buildRunAccountRecord', () => {
  it('records a sandbox run without an account', () => {
    expect(buildRunAccountRecord({ sandbox: true, scheduledAt })).toEqual({
      scheduledAt: '2026-12-14T03:30:00.000Z',
      source: 'sandbox',
    });
  });

  it('records the pool, its account, device, wake and skipped accounts', () => {
    expect(
      buildRunAccountRecord({
        deviceId: 'gw-other',
        poolAssignment: {
          accountId: 'acc-1',
          deviceId: 'gw-1',
          headroom: { session: 29, weekly: 52 },
          poolId: 'pool-1',
          routed,
          skipped: [{ accountId: 'acc-2', reason: 'offline' }],
          wake: {} as never,
        },
        scheduledAt,
      }),
    ).toEqual({
      accountId: 'acc-1',
      deviceId: 'gw-1',
      headroom: { session: 29, weekly: 52 },
      poolId: 'pool-1',
      scheduledAt: '2026-12-14T03:30:00.000Z',
      skipped: [{ accountId: 'acc-2', reason: 'offline' }],
      source: 'pool',
      woke: true,
    });
  });

  it('records a plan account that applied, over the device routing', () => {
    expect(
      buildRunAccountRecord({
        deviceId: 'gw-1',
        devicePlan: {
          accountIds: ['acc-1'],
          routing: { candidates: [routed], mode: 'pinned' },
          skipped: [],
        },
        plan: { applied: true, providerAccountId: 'acc-plan', purchaseId: 'cc_1' },
        scheduledAt,
      }),
    ).toEqual({
      accountId: 'acc-plan',
      deviceId: 'gw-1',
      purchaseId: 'cc_1',
      scheduledAt: '2026-12-14T03:30:00.000Z',
      source: 'plan',
    });
  });

  it('falls through a plan that did not apply and lists it as skipped', () => {
    expect(
      buildRunAccountRecord({
        deviceId: 'gw-1',
        plan: { applied: false, issue: 'expired', purchaseId: 'cc_1' },
        scheduledAt,
      }),
    ).toEqual({
      deviceId: 'gw-1',
      scheduledAt: '2026-12-14T03:30:00.000Z',
      skipped: [{ purchaseId: 'cc_1', reason: 'expired' }],
      source: 'device-login',
    });
  });

  it('records the device choice with its headroom', () => {
    expect(
      buildRunAccountRecord({
        deviceId: 'gw-1',
        devicePlan: {
          accountIds: ['acc-1'],
          headroom: { weekly: 60 },
          routing: { candidates: [routed], mode: 'pinned' },
          skipped: [],
        },
        scheduledAt,
      }),
    ).toEqual({
      accountId: 'acc-1',
      deviceId: 'gw-1',
      headroom: { weekly: 60 },
      scheduledAt: '2026-12-14T03:30:00.000Z',
      source: 'device-choice',
    });
  });

  it('records Auto candidates without an account until the device reports one', () => {
    expect(
      buildRunAccountRecord({
        deviceId: 'gw-1',
        devicePlan: {
          accountIds: ['acc-1', 'acc-2'],
          routing: { candidates: [routed, { externalAccountId: 'ext-b' }], mode: 'balanced' },
          skipped: [{ accountId: 'acc-3', reason: 'exhausted' }],
        },
        scheduledAt,
      }),
    ).toEqual({
      candidates: ['acc-1', 'acc-2'],
      deviceId: 'gw-1',
      scheduledAt: '2026-12-14T03:30:00.000Z',
      skipped: [{ accountId: 'acc-3', reason: 'exhausted' }],
      source: 'auto',
    });
  });

  it('records the device login when nothing routed the run, keeping why', () => {
    expect(
      buildRunAccountRecord({
        deviceId: 'gw-1',
        devicePlan: {
          accountIds: [],
          routing: null,
          skipped: [{ accountId: 'acc-3', reason: 'exhausted' }],
        },
        scheduledAt,
      }),
    ).toEqual({
      deviceId: 'gw-1',
      scheduledAt: '2026-12-14T03:30:00.000Z',
      skipped: [{ accountId: 'acc-3', reason: 'exhausted' }],
      source: 'device-login',
    });
  });
});

describe('recordRunAccount', () => {
  const scope = { db: {} as LobeChatDatabase, userId: 'user-1' };
  const record = { scheduledAt: '2026-12-14T03:30:00.000Z', source: 'sandbox' as const };

  it('merges the record under runAccount', async () => {
    mergeMetadata.mockReset().mockResolvedValue(true);

    await recordRunAccount(scope, 'op-1', record);

    expect(mergeMetadata).toHaveBeenCalledWith('op-1', { runAccount: record });
  });

  it('never throws when the write fails', async () => {
    mergeMetadata.mockReset().mockRejectedValue(new Error('db down'));

    await expect(recordRunAccount(scope, 'op-1', record)).resolves.toBeUndefined();
  });
});

describe('reportRunAccount', () => {
  const scope = { db: {} as LobeChatDatabase, userId: 'user-1' };
  const autoRecord = {
    candidates: ['acc-1', 'acc-2'],
    deviceId: 'gw-1',
    scheduledAt: '2026-12-14T03:30:00.000Z',
    source: 'auto',
  };
  const accounts = [
    { externalAccountId: 'ext-1', id: 'acc-1' },
    { externalAccountId: 'ext-2', id: 'acc-2' },
    { externalAccountId: 'ext-9', id: 'acc-9' },
  ];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T03:30:04.000Z'));
    findById.mockReset();
    listAccounts.mockReset().mockResolvedValue(accounts);
    mergeMetadata.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fills in the Auto candidate the device used', async () => {
    findById.mockResolvedValue({ metadata: { runAccount: autoRecord } });

    expect(await reportRunAccount(scope, { externalAccountId: 'ext-2', operationId: 'op-1' })).toBe(
      true,
    );
    expect(mergeMetadata).toHaveBeenCalledWith('op-1', {
      runAccount: { ...autoRecord, accountId: 'acc-2', reportedAt: '2026-12-14T03:30:04.000Z' },
    });
  });

  it('ignores an account that was not a candidate', async () => {
    findById.mockResolvedValue({ metadata: { runAccount: autoRecord } });

    expect(await reportRunAccount(scope, { externalAccountId: 'ext-9', operationId: 'op-1' })).toBe(
      false,
    );
    expect(mergeMetadata).not.toHaveBeenCalled();
  });

  it('leaves a run whose account the server chose alone', async () => {
    findById.mockResolvedValue({
      metadata: { runAccount: { ...autoRecord, accountId: 'acc-1', source: 'device-choice' } },
    });

    expect(await reportRunAccount(scope, { externalAccountId: 'ext-2', operationId: 'op-1' })).toBe(
      false,
    );
    expect(mergeMetadata).not.toHaveBeenCalled();
  });

  it('waits once for a record the dispatch has not written yet', async () => {
    findById
      .mockResolvedValueOnce({ metadata: {} })
      .mockResolvedValueOnce({ metadata: { runAccount: autoRecord } });

    expect(
      await reportRunAccount(
        scope,
        { externalAccountId: 'ext-1', operationId: 'op-1' },
        { retryMs: 0 },
      ),
    ).toBe(true);
    expect(findById).toHaveBeenCalledTimes(2);
  });
});
