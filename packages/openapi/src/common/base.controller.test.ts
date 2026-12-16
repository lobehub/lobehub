import type { Context } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { describe, expect, it, vi } from 'vitest';

import { BaseController } from './base.controller';
import { ApiErrorSchema, ApiException } from './errors';

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn().mockResolvedValue({}) }));

class TestController extends BaseController {
  respond(c: Context, error: Error) {
    return this.handleError(c, error);
  }

  apiKeyIdOf(c: Context) {
    return this.getApiKeyId(c);
  }

  oauthClientIdOf(c: Context) {
    return this.getOAuthClientId(c);
  }
}

const requestThrown = async (error: Error) => {
  const app = new Hono();
  app.get('/', (c) => new TestController().respond(c, error));
  return app.request('/');
};

const requestError = async (name: string) => {
  const error = new Error('test error');
  error.name = name;
  return requestThrown(error);
};

describe('BaseController.handleError', () => {
  it.each([
    ['BusinessError', 400],
    ['ValidationError', 400],
    ['AuthenticationError', 401],
    ['AuthorizationError', 403],
    ['NotFoundError', 404],
    ['ConflictError', 409],
  ])('maps %s to HTTP %i', async (name, status) => {
    const response = await requestError(name as string);
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ error: 'test error', success: false });
  });

  it.each([
    ['BusinessError', 'bad_request'],
    ['ValidationError', 'validation_error'],
    ['AuthenticationError', 'unauthorized'],
    ['AuthorizationError', 'forbidden'],
    ['NotFoundError', 'not_found'],
    ['ConflictError', 'conflict'],
    ['Error', 'internal_error'],
  ])('answers %s with the %s catalogue code in the shared ApiError shape', async (name, code) => {
    const body = await (await requestError(name)).json();
    expect(ApiErrorSchema.parse(body)).toMatchObject({
      code,
      error: 'test error',
      message: 'test error',
    });
  });

  it('maps a tRPC refusal to its status and code', async () => {
    const error = Object.assign(new Error('agent missing'), {
      code: 'NOT_FOUND',
      name: 'TRPCError',
    });
    const response = await requestThrown(error);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ code: 'not_found' });
  });

  it('answers 503 when a shared service reports its store unavailable', async () => {
    // The steer queue throws this when Redis cannot be read: the outcome is
    // unknown and the client must retry, which a 500 would not tell it.
    const error = Object.assign(new Error('Queue unavailable'), {
      code: 'SERVICE_UNAVAILABLE',
      name: 'TRPCError',
    });
    expect((await requestThrown(error)).status).toBe(503);
  });

  it('maps a tRPC PAYMENT_REQUIRED refusal to 402', async () => {
    const error = Object.assign(new Error('plan limit reached'), {
      code: 'PAYMENT_REQUIRED',
      name: 'TRPCError',
    });
    const response = await requestThrown(error);
    expect(response.status).toBe(402);
    await expect(response.json()).resolves.toMatchObject({ code: 'payment_required' });
  });

  it('keeps the code and details an ApiException carries', async () => {
    const response = await requestThrown(
      new ApiException(403, 'workspace_mismatch', 'wrong workspace', [
        { message: 'mismatch', path: 'header.X-Workspace-Id' },
      ]),
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      code: 'workspace_mismatch',
      details: [{ path: 'header.X-Workspace-Id' }],
    });
  });

  it('reads an insufficient_scope refusal from its message prefix', async () => {
    const response = await requestThrown(
      new HTTPException(403, { message: "insufficient_scope: missing 'agent:read'" }),
    );
    await expect(response.json()).resolves.toMatchObject({ code: 'insufficient_scope' });
  });
});

describe('BaseController.getApiKeyId', () => {
  const apiKeyIdFor = async (authType: string | null, authData: unknown) => {
    const app = new Hono();
    app.get('/', (c) => {
      c.set('authType' as never, authType as never);
      c.set('authData' as never, authData as never);
      return c.json({ apiKeyId: new TestController().apiKeyIdOf(c) ?? null });
    });
    return (await (await app.request('/')).json()).apiKeyId;
  };

  it('names the API key a key-authenticated request used', async () => {
    expect(await apiKeyIdFor('apikey', { apiKeyId: 'key_1', apiKeyName: 'ci' })).toBe('key_1');
  });

  it('names no key for an OIDC token, whatever its claims carry', async () => {
    expect(await apiKeyIdFor('oidc', { apiKeyId: 'key_1' })).toBeNull();
  });
});

describe('BaseController.getOAuthClientId', () => {
  const clientIdFor = async (authType: string | null, authData: unknown) => {
    const app = new Hono();
    app.get('/', (c) => {
      c.set('authType' as never, authType as never);
      c.set('authData' as never, authData as never);
      return c.json({ clientId: new TestController().oauthClientIdOf(c) ?? null });
    });
    return (await (await app.request('/')).json()).clientId;
  };

  it('names the OAuth client an OIDC token was issued to', async () => {
    expect(await clientIdFor('oidc', { client_id: 'lca_cli', sub: 'user-1' })).toBe('lca_cli');
  });

  it('names no client for an API key request', async () => {
    expect(await clientIdFor('apikey', { apiKeyId: 'key_1', client_id: 'lca_cli' })).toBeNull();
  });
});
