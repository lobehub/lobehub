// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { getPasskeyDomains } from '@/libs/better-auth/utils/passkeyDomain';

import { profileRouter } from './profile';

vi.mock('@/business/server/user', () => ({
  getReferralStatus: vi.fn(),
  getSubscriptionPlan: vi.fn(),
  onUserActivityForBusiness: vi.fn(),
}));
vi.mock('@/database/server', () => ({ serverDB: {} }));
vi.mock('@/database/models/user');
vi.mock('@/database/models/passkey', () => ({
  PasskeyModel: class {
    list = async () => [
      { credentialId: 'current', name: 'Phone', rpId: 'example.com' },
      { credentialId: 'legacy', name: null, rpId: 'app.example.com' },
      { credentialId: 'unrecorded', name: null, rpId: null },
    ];
  },
}));
vi.mock('@/libs/better-auth/utils/passkeyDomain', () => ({ getPasskeyDomains: vi.fn() }));
vi.mock('@/server/modules/KeyVaultsEncrypt');
vi.mock('@/server/modules/S3');
vi.mock('@/server/services/user');
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ after: vi.fn() }));

const list = async () => {
  const { passkeys, rpId } = await profileRouter
    .createCaller({ userId: 'ada' } as any)
    .getPasskeys();
  return { ids: passkeys.map(({ id }) => id), rpId };
};

describe('profileRouter.getPasskeys', () => {
  it('should leave out passkeys of another domain', async () => {
    vi.mocked(getPasskeyDomains).mockReturnValue({ rpID: 'example.com' });
    expect(await list()).toEqual({ ids: ['current', 'unrecorded'], rpId: 'example.com' });

    vi.mocked(getPasskeyDomains).mockReturnValue({
      legacyRpID: 'app.example.com',
      rpID: 'example.com',
    });
    expect(await list()).toEqual({ ids: ['current'], rpId: 'example.com' });
  });

  it('should return none when the server does not know its domain', async () => {
    vi.mocked(getPasskeyDomains).mockReturnValue({});
    expect(await list()).toEqual({ ids: [], rpId: undefined });
  });
});
