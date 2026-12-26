import { createTRPCClient, httpLink } from '@trpc/client';
import superjson from 'superjson';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  describeRequestFailure,
  jsonOnlyFetch,
  NonJsonResponseError,
  OPERATION_ID_HEADER,
  withOperationHeader,
} from './httpFailure';

/** What Cloudflare's managed WAF answers when it blocks a request. */
const cloudflareBlockPage = () =>
  new Response('<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title>', {
    headers: {
      'cf-ray': '8f1c2d3e4a5b6c7d-SJC',
      'content-type': 'text/html; charset=UTF-8',
      'server': 'cloudflare',
    },
    status: 403,
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('jsonOnlyFetch', () => {
  it('rejects an HTML block page with its status and ray id', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => cloudflareBlockPage()),
    );

    const error = await jsonOnlyFetch('https://app.example.com/trpc/lambda/x').catch((e) => e);

    expect(error).toBeInstanceOf(NonJsonResponseError);
    expect(error).toMatchObject({ cfRay: '8f1c2d3e4a5b6c7d-SJC', status: 403 });
    expect(error.message).toBe(
      'Server returned a non-JSON response (HTTP 403, text/html, cf-ray 8f1c2d3e4a5b6c7d-SJC)',
    );
  });

  it('passes JSON answers through, errors included', async () => {
    const response = new Response('{"error":{}}', {
      headers: { 'content-type': 'application/json' },
      status: 500,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response),
    );

    await expect(jsonOnlyFetch('https://app.example.com/trpc/lambda/x')).resolves.toBe(response);
  });

  it('replaces the JSON parse error a tRPC call used to fail with', async () => {
    // Before: `Unexpected token '<', "<!DOCTYPE "... is not valid JSON`.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => cloudflareBlockPage()),
    );
    const client = createTRPCClient<any>({
      links: [
        httpLink({ fetch: jsonOnlyFetch, transformer: superjson, url: 'https://x/trpc/lambda' }),
      ],
    });

    const error = await (client as any).aiAgent.heteroIngest.mutate({}).catch((e: unknown) => e);

    expect(error.message).toContain('non-JSON response (HTTP 403, text/html');
    expect(describeRequestFailure(error)).toEqual({
      fromEdge: true,
      status: 403,
      summary:
        'Server returned a non-JSON response (HTTP 403, text/html, cf-ray 8f1c2d3e4a5b6c7d-SJC)',
    });
  });
});

describe('describeRequestFailure', () => {
  it('reads the status and ray id of a JSON error answer', () => {
    const response = new Response('{}', {
      headers: { 'cf-ray': 'abc-NRT', 'content-type': 'application/json' },
      status: 500,
    });
    const error = Object.assign(new Error('Internal error'), { meta: { response } });

    expect(describeRequestFailure(error)).toEqual({
      fromEdge: false,
      status: 500,
      summary: 'HTTP 500, application/json, cf-ray abc-NRT: Internal error',
    });
  });

  it('falls back to the message for a network error', () => {
    expect(describeRequestFailure(new Error('fetch failed'))).toEqual({
      fromEdge: false,
      summary: 'fetch failed',
    });
  });
});

describe('withOperationHeader', () => {
  it('tags a request whose input names an operation', () => {
    expect(withOperationHeader({ a: '1' }, { operationId: 'op_1', events: [] })).toEqual({
      a: '1',
      [OPERATION_ID_HEADER]: 'op_1',
    });
  });

  it('leaves other requests alone', () => {
    expect(withOperationHeader({ a: '1' }, { id: 'x' })).toEqual({ a: '1' });
    expect(withOperationHeader({ a: '1' }, undefined)).toEqual({ a: '1' });
  });
});
