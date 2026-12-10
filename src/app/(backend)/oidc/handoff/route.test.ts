/**
 * @vitest-environment node
 */
import type { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from './route';

const mocks = vi.hoisted(() => ({ fetchAndConsume: vi.fn() }));

vi.mock('debug', () => ({ default: () => vi.fn() }));

vi.mock('@/database/server', () => ({ serverDB: {} }));

vi.mock('@/database/models/oauthHandoff', () => ({
  OAuthHandoffModel: class {
    fetchAndConsume = mocks.fetchAndConsume;
  },
}));

const createRequest = (search: string) =>
  new Request(`https://app.lobehub.com/oidc/handoff${search}`) as unknown as NextRequest;

describe('GET /oidc/handoff', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the credential once the browser sign-in lands', async () => {
    const record = { client: 'desktop', id: 'h1', payload: { code: 'c1', state: 'h1' } };
    mocks.fetchAndConsume.mockResolvedValue(record);

    const response = await GET(createRequest('?id=h1&client=desktop'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: record, success: true });
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('answers 404 while the sign-in is still pending', async () => {
    mocks.fetchAndConsume.mockResolvedValue(null);

    const response = await GET(createRequest('?id=h1&client=desktop'));

    expect(response.status).toBe(404);
  });

  it('answers 400 with the OAuth error when the user cancelled the sign-in', async () => {
    mocks.fetchAndConsume.mockResolvedValue({
      client: 'desktop',
      id: 'h1',
      payload: { error: 'access_denied', state: 'h1' },
    });

    const response = await GET(createRequest('?id=h1&client=desktop'));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'access_denied', success: false });
  });
});
