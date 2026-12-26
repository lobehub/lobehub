// @vitest-environment node
// The route lives under `.well-known`, a dot directory vitest excludes, so its test sits here.
import { describe, expect, it, vi } from 'vitest';

import { createRouteRequest } from '@/server/utils/routeRequest';

const auth = vi.hoisted(() => ({ ENABLE_OIDC: true }));

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.lobehub.com' } }));
vi.mock('@/envs/auth', () => ({ authEnv: auth }));
vi.mock('@/business/server/oidcResources', () => {
  const url = 'https://api.lobehub.com/api/v1';
  return {
    businessResourceServers: () => ({
      'urn:other': { audience: 'urn:other', paths: ['/other'] },
      [url]: { audience: url, paths: ['/api/v1'] },
    }),
  };
});

const { GET: getProtectedResourceMetadata } =
  await import('@/server/routeHandlers/well-known/oauth-protected-resource/api/v1/route');

const { GET: getMcpMetadata } =
  await import('@/server/routeHandlers/well-known/oauth-protected-resource/mcp/route');

describe('GET /.well-known/oauth-protected-resource/mcp', () => {
  it('describes the MCP endpoint and its issuer (RFC 9728)', async () => {
    auth.ENABLE_OIDC = true;
    const res = getMcpMetadata();

    expect(await res.json()).toMatchObject({
      authorization_servers: ['https://app.lobehub.com/oidc'],
      resource: 'https://app.lobehub.com/mcp',
      resource_name: 'LobeHub MCP',
    });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('names no authorization server without OIDC: only API keys work', async () => {
    auth.ENABLE_OIDC = false;

    expect(await getMcpMetadata().json()).not.toHaveProperty('authorization_servers');
  });
});

const read = (headers: Record<string, string> = {}) =>
  getProtectedResourceMetadata(
    createRouteRequest('http://10.0.0.1:3210/.well-known/oauth-protected-resource/api/v1', {
      headers,
    }),
  );

describe('GET /.well-known/oauth-protected-resource/api/v1', () => {
  it('describes the /api/v1 resource and its issuer (RFC 9728)', async () => {
    auth.ENABLE_OIDC = true;
    const res = await read();
    const body = await res.json();

    expect(body.resource).toBe('https://app.lobehub.com/api/v1');
    expect(body.authorization_servers).toEqual(['https://app.lobehub.com/oidc']);
    expect(body.bearer_methods_supported).toEqual(['header']);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('names no authorization server without OIDC', async () => {
    auth.ENABLE_OIDC = false;

    expect(await (await read()).json()).not.toHaveProperty('authorization_servers');
  });

  // A client compares `resource` with the address it knows, and trusts nothing else.
  it('names the address of the API that the client has used', async () => {
    auth.ENABLE_OIDC = true;
    expect((await read()).headers.get('Vary')).toBe('Host, X-Forwarded-Host');
    const resourceAt = async (headers: Record<string, string>) =>
      (await (await read(headers)).json()).resource;

    const other = 'https://api.lobehub.com/api/v1';
    expect(await resourceAt({ host: 'api.lobehub.com' })).toBe(other);
    expect(await resourceAt({ 'host': '10.0.0.1', 'x-forwarded-host': 'API.lobehub.com' })).toBe(
      other,
    );
    expect(await resourceAt({ host: 'evil.example.com' })).toBe('https://app.lobehub.com/api/v1');
  });
});
