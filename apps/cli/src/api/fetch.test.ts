import { afterEach, describe, expect, it, vi } from 'vitest';

import { cliClientHeaders } from '../constants/clientIdentity';
import { cliFetch } from './fetch';

const ok = () => new Response('{}', { headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cliFetch', () => {
  it('adds client identity headers to a plain object', async () => {
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal('fetch', fetchMock);

    await cliFetch('https://app.lobehub.com/trpc/lambda', {
      headers: { 'Content-Type': 'application/json', 'Oidc-Auth': 'token' },
      method: 'POST',
    });

    expect(fetchMock).toHaveBeenCalledWith('https://app.lobehub.com/trpc/lambda', {
      headers: {
        ...cliClientHeaders,
        'Content-Type': 'application/json',
        'Oidc-Auth': 'token',
      },
      method: 'POST',
    });
  });

  it('adds client identity headers when the request has no headers', async () => {
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal('fetch', fetchMock);

    await cliFetch('https://app.lobehub.com/api/v1/me');

    expect(fetchMock.mock.calls[0][1]).toEqual({ headers: { ...cliClientHeaders } });
  });

  it('merges Headers instances and lets the caller override defaults', async () => {
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal('fetch', fetchMock);

    await cliFetch('https://app.lobehub.com/api/v1/me', {
      headers: new Headers({ 'User-Agent': 'custom-agent', 'x-trace-id': 'trace-1' }),
    });

    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers['user-agent']).toBe('custom-agent');
    expect(headers['x-lobe-client-version']).toBe(cliClientHeaders['x-lobe-client-version']);
    expect(headers['x-trace-id']).toBe('trace-1');
    expect(Object.keys(headers).filter((k) => k.toLowerCase() === 'user-agent')).toHaveLength(1);
  });

  it('merges array headers', async () => {
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal('fetch', fetchMock);

    await cliFetch('https://app.lobehub.com/api/v1/me', {
      headers: [['accept', 'application/json']],
    });

    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      ...cliClientHeaders,
      accept: 'application/json',
    });
  });

  it('reads headers from a Request when init has none', async () => {
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal('fetch', fetchMock);

    await cliFetch(new Request('https://app.lobehub.com/api/v1/me', { headers: { 'x-a': '1' } }));

    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      ...cliClientHeaders,
      'x-a': '1',
    });
  });
});
