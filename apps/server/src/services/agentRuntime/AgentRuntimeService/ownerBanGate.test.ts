import { describe, expect, it, vi } from 'vitest';

import { isRunOwnerBanned } from './ownerBanGate';

const dbReturning = (rows: unknown[] | Error) => {
  const limit =
    rows instanceof Error ? vi.fn().mockRejectedValue(rows) : vi.fn().mockResolvedValue(rows);
  return {
    select: vi.fn(() => ({ from: () => ({ where: () => ({ limit }) }) })),
  } as any;
};

describe('isRunOwnerBanned', () => {
  it('is false for an active owner', async () => {
    const db = dbReturning([{ banExpires: null, banned: false }]);
    expect(await isRunOwnerBanned(db, 'user-1', 'op-1', 0)).toBe(false);
  });

  it('is true for a permanent ban', async () => {
    const db = dbReturning([{ banExpires: null, banned: true }]);
    expect(await isRunOwnerBanned(db, 'user-1', 'op-1', 0)).toBe(true);
  });

  it('is true for a ban that has not expired yet', async () => {
    const db = dbReturning([{ banExpires: new Date(Date.now() + 60_000), banned: true }]);
    expect(await isRunOwnerBanned(db, 'user-1', 'op-1', 0)).toBe(true);
  });

  it('is false once the ban has expired', async () => {
    const db = dbReturning([{ banExpires: new Date(Date.now() - 60_000), banned: true }]);
    expect(await isRunOwnerBanned(db, 'user-1', 'op-1', 0)).toBe(false);
  });

  it('is false when the owner row is missing', async () => {
    expect(await isRunOwnerBanned(dbReturning([]), 'user-1', 'op-1', 0)).toBe(false);
  });

  it('fails open when the read fails', async () => {
    const db = dbReturning(new Error('db down'));
    expect(await isRunOwnerBanned(db, 'user-1', 'op-1', 0)).toBe(false);
  });
});
