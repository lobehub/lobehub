/**
 * @vitest-environment node
 */
import type { Readable } from 'node:stream';

import type { SelectiveBodyContext } from 'oidc-provider/lib/shared/selective_body.js';
import { describe, expect, it, vi } from 'vitest';

import type { RouteRequest } from '@/server/utils/routeRequest';

import type * as Issuer from './issuer';

vi.mock('debug', () => ({
  default: () => vi.fn(),
}));

vi.mock('@/envs/app', () => ({
  appEnv: {
    APP_URL: 'https://example.com',
  },
}));

const issuer = vi.hoisted(() => ({ movedTo: undefined as string | undefined }));

vi.mock('./issuer', async (importOriginal) => {
  const original = await importOriginal<typeof Issuer>();
  return { ...original, oidcIssuerOrigin: () => issuer.movedTo ?? original.oidcIssuerOrigin() };
});

const readStream = async (stream: Readable) => {
  const chunks: Buffer[] = [];

  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks).toString();
};

describe('OIDC HTTP adapter', () => {
  describe('createNodeResponse', () => {
    it('captures statusCode assignments made by Koa', async () => {
      const resolvePromise = vi.fn();
      const { createNodeResponse } = await import('./http-adapter');
      const responseCollector = createNodeResponse(resolvePromise);

      responseCollector.nodeResponse.statusCode = 500;
      responseCollector.nodeResponse.end('Internal Server Error');

      expect(responseCollector.responseStatus).toBe(500);
      expect(responseCollector.responseBody).toBe('Internal Server Error');
      expect(resolvePromise).toHaveBeenCalledOnce();
    });
  });

  describe('toFetchHeaders', () => {
    it('keeps each cookie the provider sets as its own Set-Cookie header', async () => {
      const { createNodeResponse, toFetchHeaders } = await import('./http-adapter');
      const responseCollector = createNodeResponse(vi.fn());

      responseCollector.nodeResponse.setHeader('set-cookie', [
        '_interaction=uid; path=/; httponly',
        '_interaction_resume=uid; path=/oidc/auth/uid; httponly',
      ]);
      responseCollector.nodeResponse.setHeader('location', '/oauth/consent/uid');

      const headers = toFetchHeaders(responseCollector.responseHeaders);
      expect(headers.getSetCookie()).toEqual([
        '_interaction=uid; path=/; httponly',
        '_interaction_resume=uid; path=/oidc/auth/uid; httponly',
      ]);
      expect(headers.get('location')).toBe('/oauth/consent/uid');
    });
  });

  describe('createNodeRequest', () => {
    it('hands discovery to the provider route it hardcodes', async () => {
      const request = new Request(
        'https://example.com/oidc/.well-known/openid-configuration',
      ) as unknown as RouteRequest;

      const { createNodeRequest } = await import('./http-adapter');
      const nodeRequest = await createNodeRequest(request);

      expect(nodeRequest.url).toBe('/.well-known/openid-configuration');
    });

    it('leaves the prefixed routes untouched', async () => {
      const { createNodeRequest } = await import('./http-adapter');

      for (const path of ['/oidc/jwks', '/oidc/me', '/oidc/auth', '/oidc/token']) {
        const request = new Request(`https://example.com${path}`) as unknown as RouteRequest;
        const nodeRequest = await createNodeRequest(request);

        expect(nodeRequest.url).toBe(path);
      }
    });

    it('pins the host to APP_URL even when a proxy forwards another domain', async () => {
      const request = new Request('https://lobehub-cloud-next-stable.vercel.app/oidc/device/auth', {
        headers: {
          'host': 'lobehub-cloud-next-stable.vercel.app',
          'x-forwarded-host': 'lobehub-cloud-next-stable.vercel.app',
          'x-forwarded-proto': 'http',
        },
        method: 'POST',
      }) as unknown as RouteRequest;

      const { createNodeRequest } = await import('./http-adapter');
      const nodeRequest = await createNodeRequest(request);

      expect(nodeRequest.headers).toMatchObject({
        'host': 'example.com',
        'x-forwarded-host': 'example.com',
        'x-forwarded-proto': 'https',
      });
    });

    it('pins the host to the issuer origin when it is not APP_URL', async () => {
      issuer.movedTo = 'https://id.example.com';
      try {
        const request = new Request('https://example.com/oidc/token', {
          headers: { host: 'example.com' },
          method: 'POST',
        }) as unknown as RouteRequest;

        const { createNodeRequest } = await import('./http-adapter');
        const nodeRequest = await createNodeRequest(request);

        expect(nodeRequest.headers).toMatchObject({
          'host': 'id.example.com',
          'x-forwarded-host': 'id.example.com',
          'x-forwarded-proto': 'https',
        });
      } finally {
        issuer.movedTo = undefined;
      }
    });

    it('serves discovery asked for on APP_URL with the issuer it had there before the move', async () => {
      issuer.movedTo = 'https://id.example.com';
      try {
        const { createNodeRequest } = await import('./http-adapter');
        const { issuerForContext } = await import('./grantIssuer');
        const discovery = (host: string) =>
          createNodeRequest(
            new Request(`https://${host}/oidc/.well-known/openid-configuration`, {
              headers: { host },
            }) as unknown as RouteRequest,
          );

        const legacy = await discovery('example.com');
        expect(legacy.headers).toMatchObject({
          'host': 'example.com',
          'x-forwarded-host': 'example.com',
        });
        expect(issuerForContext({ req: legacy } as any, 'https://id.example.com/oidc')).toBe(
          'https://example.com/oidc',
        );

        const moved = await discovery('id.example.com');
        expect(moved.headers).toMatchObject({ host: 'id.example.com' });
        expect(issuerForContext({ req: moved } as any, 'https://id.example.com/oidc')).toBe(
          'https://id.example.com/oidc',
        );
      } finally {
        issuer.movedTo = undefined;
      }
    });

    it('reads the host a proxy forwarded, not the one it called', async () => {
      issuer.movedTo = 'https://id.example.com';
      try {
        const { createNodeRequest } = await import('./http-adapter');
        const nodeRequest = await createNodeRequest(
          new Request('https://example.com/oidc/.well-known/openid-configuration', {
            headers: { 'host': 'example.com', 'x-forwarded-host': 'id.example.com' },
          }) as unknown as RouteRequest,
        );

        expect(nodeRequest.headers).toMatchObject({ host: 'id.example.com' });
      } finally {
        issuer.movedTo = undefined;
      }
    });

    it('passes POST bodies through as a readable Node stream without pre-parsing', async () => {
      const body = 'grant_type=authorization_code&code=test-code';
      const request = new Request('https://example.com/oidc/token?client_id=test', {
        body,
        headers: {
          'content-length': String(Buffer.byteLength(body)),
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': '203.0.113.10',
        },
        method: 'POST',
      }) as unknown as RouteRequest;

      const { createNodeRequest } = await import('./http-adapter');
      const nodeRequest = await createNodeRequest(request);

      expect(nodeRequest).toMatchObject({
        method: 'POST',
        url: '/oidc/token?client_id=test',
      });
      expect(nodeRequest.socket.remoteAddress).toBe('203.0.113.10');
      expect(nodeRequest.readable).toBe(true);
      expect('body' in nodeRequest).toBe(false);
      await expect(readStream(nodeRequest as unknown as Readable)).resolves.toBe(body);
    });

    it('keeps token endpoint form parameters parseable by oidc-provider', async () => {
      const body = new URLSearchParams({
        client_id: 'lobehub-desktop',
        code: 'test-code',
        code_verifier: 'test-verifier',
        grant_type: 'authorization_code',
        redirect_uri: 'https://example.com/oidc/callback/desktop',
      }).toString();
      const request = new Request('https://example.com/oidc/token', {
        body,
        headers: {
          'content-length': String(Buffer.byteLength(body)),
          'content-type': 'application/x-www-form-urlencoded',
        },
        method: 'POST',
      }) as unknown as RouteRequest;

      const { createNodeRequest } = await import('./http-adapter');
      const { urlencoded } = await import('oidc-provider/lib/shared/selective_body.js');
      const nodeRequest = await createNodeRequest(request);
      const ctx: SelectiveBodyContext = {
        charset: 'utf8',
        is: (contentType: string) => contentType === 'application/x-www-form-urlencoded',
        /** oidc-provider only parses URL-encoded bodies for POST requests. */
        method: nodeRequest.method,
        oidc: {},
        req: nodeRequest,
        request: { length: Buffer.byteLength(body) },
      };

      await urlencoded(ctx, async () => {});

      expect(ctx.oidc.body).toMatchObject({
        client_id: 'lobehub-desktop',
        code: 'test-code',
        code_verifier: 'test-verifier',
        grant_type: 'authorization_code',
        redirect_uri: 'https://example.com/oidc/callback/desktop',
      });
    });

    it('does not consume an explicitly empty request body', async () => {
      const arrayBuffer = vi.fn();
      const request = {
        arrayBuffer,
        body: new ReadableStream(),
        headers: new Headers({ 'content-length': '0' }),
        method: 'POST',
        url: 'https://example.com/oidc/token',
      } as unknown as RouteRequest;

      const { createNodeRequest } = await import('./http-adapter');
      const nodeRequest = await createNodeRequest(request);

      expect(arrayBuffer).not.toHaveBeenCalled();
      expect(nodeRequest.readable).toBe(true);
      await expect(readStream(nodeRequest as unknown as Readable)).resolves.toBe('');
    });
  });
});
