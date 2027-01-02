import { describe, expect, it, vi } from 'vitest';

import { owners } from '@/server/modules/AgentRuntime/__tests__/bothEngines/access/runChecks.json';

import { isRunOwnerBanned } from './ownerBanGate';

const dbReturning = (rows: unknown[] | Error) => {
  const limit =
    rows instanceof Error ? vi.fn().mockRejectedValue(rows) : vi.fn().mockResolvedValue(rows);
  return {
    select: vi.fn(() => ({ from: () => ({ where: () => ({ limit }) }) })),
  } as any;
};

describe('isRunOwnerBanned', () => {
  // The engine in Go is checked against the same cases.
  it.each(owners)('$name', async ({ allowed, banned = false, expiresInSeconds }) => {
    const banExpires =
      expiresInSeconds === undefined ? null : new Date(Date.now() + expiresInSeconds * 1000);
    const db = dbReturning([{ banExpires, banned }]);
    expect(await isRunOwnerBanned(db, 'user-1', 'op-1', 0)).toBe(!allowed);
  });

  it('is false when the owner row is missing', async () => {
    expect(await isRunOwnerBanned(dbReturning([]), 'user-1', 'op-1', 0)).toBe(false);
  });

  it('fails open when the read fails', async () => {
    const db = dbReturning(new Error('db down'));
    expect(await isRunOwnerBanned(db, 'user-1', 'op-1', 0)).toBe(false);
  });
});
