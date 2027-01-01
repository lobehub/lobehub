// @vitest-environment node
import { decodeJwt } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { validateOIDCJWT } from '@/libs/oidc-provider/jwt';
import { createContextInner } from '@/libs/trpc/lambda/context';

import { goApiRouter } from './goApi';

const env = vi.hoisted(() => ({ GO_API_URL: undefined as string | undefined }));
vi.mock('@/envs/goApi', () => ({ goApiEnv: env }));
vi.mock('@/envs/auth', async (original) => {
  const { signsTickets } = await import('@/server/modules/GoAgentRuntime/tickets.testHelper');
  return signsTickets(await original());
});

type Context = Parameters<typeof createContextInner>[0];
const getTicket = async (context: Context) =>
  goApiRouter.createCaller(await createContextInner(context)).getTicket();

describe('goApi.getTicket', () => {
  beforeEach(() => {
    env.GO_API_URL = 'http://api.test';
  });

  it('names the user to the API service, for five minutes', async () => {
    const { expiresIn, token } = await getTicket({ userId: 'user_a' });
    const claims = decodeJwt(token);

    expect(expiresIn).toBe(300);
    expect(claims).toMatchObject({
      aud: 'urn:lobehub:api',
      iss: 'urn:lobehub:internal',
      purpose: 'api-ticket',
      sub: 'user_a',
    });
    expect(claims.exp! - claims.iat!).toBe(300);
    await expect(validateOIDCJWT(token)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it.each([
    ['an API key with scopes', { apiKeyScopes: ['chat:read'], userId: 'user_a' }],
    ['an API key for everything', { apiKeyScopes: null, userId: 'user_a' }],
    ['a token', { oidcAuth: { payload: {}, sub: 'user_a' }, userId: 'user_a' }],
  ])('gives none for %s', async (_, context) => {
    await expect(getTicket(context)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('gives none to somebody who is not signed in', async () => {
    await expect(getTicket({ userId: null })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('gives none without the service', async () => {
    env.GO_API_URL = undefined;
    await expect(getTicket({ userId: 'user_a' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
