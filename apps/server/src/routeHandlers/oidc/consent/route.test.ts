/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InteractionNotFoundError } from '@/server/services/oidc/types';
import type { RouteRequest } from '@/server/utils/routeRequest';

import { POST } from './route';

const mocks = vi.hoisted(() => ({
  authorizeOIDCClientAccess: vi.fn(),
  clearCurrentOIDCSession: vi.fn(),
  latestPreviewOrigin: vi.fn(),
  getInteractionDetails: vi.fn(),
  getInteractionResult: vi.fn(),
  getUserAuth: vi.fn(),
  approveConsent: vi.fn(),
  resolveReviewAccess: vi.fn(),
}));

vi.mock('@/business/server/oidcClientAccess', () => ({
  authorizeOIDCClientAccess: mocks.authorizeOIDCClientAccess,
}));

vi.mock('@/libs/oidc-provider/session-cleanup', () => ({
  clearCurrentOIDCSession: mocks.clearCurrentOIDCSession,
}));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(async () => ({})) }));

vi.mock('@/server/services/acceptanceReview/access', () => ({
  resolveReviewAccess: mocks.resolveReviewAccess,
}));

vi.mock('@/server/services/acceptanceReview/previewOrigin', () => ({
  latestPreviewOrigin: mocks.latestPreviewOrigin,
}));
vi.mock('debug', () => ({ default: () => vi.fn() }));

vi.mock('@lobechat/utils/server', () => ({ getUserAuth: mocks.getUserAuth }));

vi.mock('@/server/services/oidc', () => ({
  OIDCService: {
    initialize: vi.fn(async () => ({
      approveConsent: mocks.approveConsent,
      getInteractionDetails: mocks.getInteractionDetails,
      getInteractionResult: mocks.getInteractionResult,
    })),
  },
}));

const createRequest = (fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  return new Request('https://lobehub-cloud-next-stable.vercel.app/oidc/consent', {
    body,
    headers: { origin: 'https://lobehub.com' },
    method: 'POST',
  }) as unknown as RouteRequest;
};

describe('POST /oidc/consent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUserAuth.mockResolvedValue({ userId: 'user-1' });
    mocks.authorizeOIDCClientAccess.mockResolvedValue({ allowed: true });
    mocks.getInteractionDetails.mockResolvedValue({
      params: { client_id: 'lobehub-desktop' },
      prompt: { details: {}, name: 'login' },
    });
    mocks.getInteractionResult.mockResolvedValue(
      'https://app.lobehub.com/oidc/auth/uid-1?resume=1',
    );
  });

  it('redirects back into the provider on the origin the browser is using', async () => {
    const response = await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/oidc/auth/uid-1?resume=1');
    expect(mocks.getInteractionResult).toHaveBeenCalledWith('uid-1', {
      login: { accountId: 'user-1', remember: true },
    });
  });

  it('returns 400 when the interaction session is gone', async () => {
    mocks.getInteractionDetails.mockRejectedValue(new InteractionNotFoundError());

    const response = await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

    expect(response.status).toBe(400);
    expect(mocks.getInteractionResult).not.toHaveBeenCalled();
  });

  it('returns 400 when an earlier answer has used up the interaction', async () => {
    mocks.getInteractionResult.mockRejectedValue(new InteractionNotFoundError());

    const response = await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

    expect(response.status).toBe(400);
  });

  describe('provider session of another account', () => {
    beforeEach(() => {
      mocks.getInteractionDetails.mockResolvedValue({
        params: {
          client_id: 'third-party',
          redirect_uri: 'https://client.example/cb',
          resource: ['urn:a', 'urn:b'],
          state: 's1',
        },
        prompt: { details: {}, name: 'consent' },
        session: { accountId: 'user-old' },
      });
      mocks.clearCurrentOIDCSession.mockImplementation(async (_db, context) => {
        context.setCookie('_session', '', { expires: new Date(0), httpOnly: true, path: '/' });
        return true;
      });
    });

    it('drops the stale session and restarts the authorization instead of granting', async () => {
      const response = await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe(
        '/oidc/auth?client_id=third-party&redirect_uri=https%3A%2F%2Fclient.example%2Fcb&resource=urn%3Aa&resource=urn%3Ab&state=s1',
      );
      expect(response.headers.get('set-cookie')).toContain('_session=;');
      expect(mocks.clearCurrentOIDCSession).toHaveBeenCalledTimes(1);
      expect(mocks.approveConsent).not.toHaveBeenCalled();
      expect(mocks.getInteractionResult).not.toHaveBeenCalled();
    });

    it('restarts without the session even when the OIDC service cannot end it', async () => {
      mocks.clearCurrentOIDCSession.mockImplementation(async (_db, context) => {
        context.setCookie('_session', '', { expires: new Date(0), httpOnly: true, path: '/' });
        throw new Error('unavailable');
      });

      const response = await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

      expect(response.status).toBe(303);
      expect(response.headers.get('set-cookie')).toContain('_session=;');
    });

    it('does not restart while the browser still has the session', async () => {
      mocks.clearCurrentOIDCSession.mockRejectedValue(new Error('unavailable'));

      const response = await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

      expect(response.status).toBe(500);
    });

    it("keeps the session of this domain when the authorization is on the service's own", async () => {
      mocks.getInteractionDetails.mockResolvedValue({
        directUrl: 'https://oidc.example',
        params: { client_id: 'third-party' },
        prompt: { details: {}, name: 'consent' },
        session: { accountId: 'user-old' },
      });

      const response = await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toMatch('https://oidc.example/auth?');
      expect(response.headers.has('set-cookie')).toBe(false);
      expect(mocks.clearCurrentOIDCSession).not.toHaveBeenCalled();
    });

    it('grants as usual when the session belongs to the signed-in account', async () => {
      mocks.getUserAuth.mockResolvedValue({ userId: 'user-old' });
      mocks.approveConsent.mockResolvedValue('http://internal-host/oidc/auth/uid-1');

      await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

      expect(mocks.clearCurrentOIDCSession).not.toHaveBeenCalled();
      expect(mocks.approveConsent).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: expect.objectContaining({ name: 'consent' }) }),
        'user-old',
      );
    });
  });

  describe('gated client', () => {
    beforeEach(() => {
      mocks.getInteractionDetails.mockResolvedValue({
        params: { client_id: 'gated-client' },
        prompt: { details: {}, name: 'consent' },
      });
      mocks.approveConsent.mockResolvedValue('http://internal-host/oidc/auth/uid-1');
    });

    it('sends a user without access back to the consent page with the reason', async () => {
      mocks.authorizeOIDCClientAccess.mockResolvedValue({ allowed: false, reason: 'codeInvalid' });

      const response = await POST(
        createRequest({ accessCode: ' BAD1 ', consent: 'accept', uid: 'uid-1' }),
      );

      expect(mocks.authorizeOIDCClientAccess).toHaveBeenCalledWith({
        accessCode: 'BAD1',
        clientId: 'gated-client',
        userId: 'user-1',
      });
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/oauth/consent/uid-1?accessError=codeInvalid');
      expect(mocks.approveConsent).not.toHaveBeenCalled();
      expect(mocks.getInteractionResult).not.toHaveBeenCalled();
    });

    it('issues the grant once access is allowed', async () => {
      await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

      expect(mocks.authorizeOIDCClientAccess).toHaveBeenCalledWith({
        accessCode: undefined,
        clientId: 'gated-client',
        userId: 'user-1',
      });
      expect(mocks.approveConsent).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: expect.objectContaining({ name: 'consent' }) }),
        'user-1',
      );
    });

    it('does not check access when the user denies', async () => {
      await POST(createRequest({ consent: 'deny', uid: 'uid-1' }));

      expect(mocks.authorizeOIDCClientAccess).not.toHaveBeenCalled();
    });
  });

  describe('acceptance review client', () => {
    const RESOURCE = 'urn:lobehub:acceptance:7f0c9a7e-0000-4000-8000-000000000001';

    beforeEach(() => {
      mocks.getInteractionDetails.mockResolvedValue({
        params: { client_id: 'lobehub-acceptance', resource: RESOURCE },
        prompt: {
          details: { missingResourceScopes: { [RESOURCE]: ['acceptance:review'] } },
          name: 'consent',
        },
      });
      mocks.approveConsent.mockResolvedValue('http://internal-host/oidc/auth/uid-1');
    });

    it('denies the grant when the reviewer cannot read the acceptance', async () => {
      mocks.resolveReviewAccess.mockResolvedValue(null);

      await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

      expect(mocks.getInteractionResult).toHaveBeenCalledWith('uid-1', {
        error: 'access_denied',
        error_description: 'No access to this acceptance',
      });
      expect(mocks.approveConsent).not.toHaveBeenCalled();
    });

    it('tells the toolbar it was opened away from the preview origin', async () => {
      mocks.resolveReviewAccess.mockResolvedValue({ acceptance: {}, can: {} });
      mocks.latestPreviewOrigin.mockResolvedValue('https://pr-12.preview.app');
      mocks.getInteractionDetails.mockResolvedValue({
        params: {
          client_id: 'lobehub-acceptance',
          resource: `${RESOURCE}:https%3A%2F%2Fevil.example`,
        },
        prompt: { details: {}, name: 'consent' },
      });

      for (const consent of ['accept', 'deny']) {
        mocks.getInteractionResult.mockClear();
        await POST(createRequest({ consent, uid: 'uid-1' }));
        expect(mocks.getInteractionResult).toHaveBeenCalledWith('uid-1', {
          error: 'wrong_origin',
          error_description: 'Open this acceptance from its preview address',
        });
      }
      expect(mocks.approveConsent).not.toHaveBeenCalled();
    });

    it('grants a reviewer who can read the acceptance', async () => {
      mocks.resolveReviewAccess.mockResolvedValue({ acceptance: {}, can: {} });

      await POST(createRequest({ consent: 'accept', uid: 'uid-1' }));

      expect(mocks.resolveReviewAccess).toHaveBeenCalledWith(
        {},
        'user-1',
        '7f0c9a7e-0000-4000-8000-000000000001',
      );
      expect(mocks.approveConsent).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: expect.objectContaining({ name: 'consent' }) }),
        'user-1',
      );
    });
  });
});
