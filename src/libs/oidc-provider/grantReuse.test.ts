import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reusableGrantId } from './grantReuse';

const getOIDCClientAccess = vi.hoisted(() => vi.fn());
vi.mock('@/business/server/oidcClientAccess', () => ({ getOIDCClientAccess }));

describe('reusableGrantId', () => {
  beforeEach(() => {
    getOIDCClientAccess.mockReset();
  });

  it('reuses the earlier grant while the user has access', async () => {
    getOIDCClientAccess.mockResolvedValue({ allowed: true });

    await expect(
      reusableGrantId({ accountId: 'user-1', clientId: 'gated-client', grantId: 'grant-1' }),
    ).resolves.toBe('grant-1');
    expect(getOIDCClientAccess).toHaveBeenCalledWith({
      clientId: 'gated-client',
      userId: 'user-1',
    });
  });

  it('drops the earlier grant so the consent page can ask for an access code', async () => {
    getOIDCClientAccess.mockResolvedValue({ allowed: false, reason: 'codeRequired' });

    await expect(
      reusableGrantId({ accountId: 'user-1', clientId: 'gated-client', grantId: 'grant-1' }),
    ).resolves.toBeUndefined();
  });

  it('does not check access when there is no grant to reuse', async () => {
    await expect(
      reusableGrantId({ accountId: 'user-1', clientId: 'gated-client' }),
    ).resolves.toBeUndefined();
    expect(getOIDCClientAccess).not.toHaveBeenCalled();
  });

  it('reuses nothing without a signed-in account', async () => {
    await expect(
      reusableGrantId({ clientId: 'gated-client', grantId: 'grant-1' }),
    ).resolves.toBeUndefined();
    expect(getOIDCClientAccess).not.toHaveBeenCalled();
  });
});
