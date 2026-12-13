import type { LobeChatDatabase } from '@lobechat/database';
import { describe, expect, it, vi } from 'vitest';

import { buildRunAccountRecord, recordRunAccount } from './runAccountRecord';

const { mergeMetadata } = vi.hoisted(() => ({ mergeMetadata: vi.fn() }));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    mergeMetadata = mergeMetadata;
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
