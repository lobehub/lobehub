import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deviceUnlockVault } from './deviceUnlockVault';

const creds = vi.hoisted(() => ({
  createKV: { mutate: vi.fn() },
  get: { query: vi.fn() },
  list: { query: vi.fn() },
  update: { mutate: vi.fn() },
}));

vi.mock('@/libs/trpc/client', () => ({
  createWorkspaceLambdaClient: vi.fn(() => ({ market: { creds } })),
}));

const KEY = 'lobehub-device-unlock-mac-1';

describe('deviceUnlockVault', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    creds.list.query.mockResolvedValue({ data: [{ id: 3, key: 'github-token-x7k2m9' }] });
  });

  it('has nothing for a Mac whose password was never saved', async () => {
    expect(await deviceUnlockVault.read('mac-1')).toBeUndefined();
    expect(creds.get.query).not.toHaveBeenCalled();
  });

  it('reads the saved password of that Mac only', async () => {
    creds.list.query.mockResolvedValue({ data: [{ id: 7, key: KEY }] });
    creds.get.query.mockResolvedValue({ plaintext: { MAC_LOGIN_PASSWORD: 'secret' } });
    expect(await deviceUnlockVault.read('mac-1')).toBe('secret');
    expect(creds.get.query).toHaveBeenCalledWith({ decrypt: true, id: 7 });
  });

  it('creates the entry the first time and replaces its password afterwards', async () => {
    await deviceUnlockVault.save('mac-1', 'Mac login password · Studio', 'one');
    expect(creds.createKV.mutate).toHaveBeenCalledWith({
      key: KEY,
      name: 'Mac login password · Studio',
      type: 'kv-env',
      values: { MAC_LOGIN_PASSWORD: 'one' },
    });

    creds.list.query.mockResolvedValue({ data: [{ id: 7, key: KEY }] });
    await deviceUnlockVault.save('mac-1', 'Mac login password · Studio', 'two');
    expect(creds.update.mutate).toHaveBeenCalledWith({
      id: 7,
      values: { MAC_LOGIN_PASSWORD: 'two' },
    });
    expect(creds.createKV.mutate).toHaveBeenCalledTimes(1);
  });
});
