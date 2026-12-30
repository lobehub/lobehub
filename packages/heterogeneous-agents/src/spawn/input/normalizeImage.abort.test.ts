import { describe, expect, it } from 'vitest';

import { normalizeImage } from './normalizeImage';

const stuckFetcher = (() => new Promise(() => {})) as unknown as typeof fetch;
const source = { type: 'url' as const, url: 'https://example.test/a.png' };

describe('normalizeImage URL download limits', () => {
  it('gives up on a download that exceeds its time budget', async () => {
    await expect(
      normalizeImage(source, { fetchTimeoutMs: 20, fetcher: stuckFetcher }),
    ).rejects.toThrow('Failed to fetch image at https://example.test/a.png: timed out after 20ms');
  });

  it('redacts the query string in the timeout message', async () => {
    await expect(
      normalizeImage(
        { type: 'url', url: 'https://example.test/a.png?X-Sig=secret#frag' },
        { fetchTimeoutMs: 10, fetcher: stuckFetcher },
      ),
    ).rejects.toThrow(/^Failed to fetch image at https:\/\/example\.test\/a\.png: timed out/);
  });

  it('redacts the query string in the non-OK message', async () => {
    const fetcher = (async () => ({ ok: false, status: 403, statusText: 'Forbidden' })) as any;
    await expect(
      normalizeImage({ type: 'url', url: 'https://example.test/a.png?X-Sig=secret' }, { fetcher }),
    ).rejects.toThrow(/^Failed to fetch image at https:\/\/example\.test\/a\.png: 403 Forbidden$/);
  });

  it('stops at once when the caller aborts, even if the fetcher ignores its signal', async () => {
    const abort = new AbortController();
    const pending = normalizeImage(source, { fetcher: stuckFetcher, signal: abort.signal });
    abort.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
  });

  it('passes the abort signal to the fetcher', async () => {
    let seen: AbortSignal | undefined;
    const fetcher = (async (_url: unknown, init?: RequestInit) => {
      seen = init?.signal ?? undefined;
      return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
        headers: { 'content-type': 'image/png' },
      });
    }) as unknown as typeof fetch;
    const image = await normalizeImage(source, { fetcher });
    expect(image.mediaType).toBe('image/png');
    expect(seen).toBeInstanceOf(AbortSignal);
  });
});
