import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { compressResponse, type PublicFile, servePublicFile } from './publicFile';

let dir: string;
let script: PublicFile;
let image: PublicFile;
const scriptText = 'export const value = "lobehub";\n'.repeat(200);

const fileAt = (filePath: string): PublicFile => {
  const stats = statSync(filePath);
  return { filePath, mtimeMs: stats.mtimeMs, size: stats.size };
};

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'hono-public-file-'));
  mkdirSync(path.join(dir, 'assets'));
  writeFileSync(path.join(dir, 'assets/index-abc123.js'), scriptText);
  writeFileSync(path.join(dir, 'logo.png'), Buffer.alloc(4096, 7));
  script = fileAt(path.join(dir, 'assets/index-abc123.js'));
  image = fileAt(path.join(dir, 'logo.png'));
});

afterAll(() => rmSync(dir, { force: true, recursive: true }));

const request = (headers: Record<string, string> = {}, method = 'GET') =>
  new Request('http://localhost/x', { headers, method });

const bytes = async (response: Response) => Buffer.from(await response.arrayBuffer());

describe('servePublicFile', () => {
  it('sends brotli when the browser accepts it', async () => {
    const response = servePublicFile(
      request({ 'accept-encoding': 'gzip, deflate, br' }),
      script,
      '/x.js',
    );

    expect(response.headers.get('content-encoding')).toBe('br');
    expect(response.headers.get('vary')).toBe('Accept-Encoding');
    expect(response.headers.get('content-length')).toBeNull();
    expect(brotliDecompressSync(await bytes(response)).toString()).toBe(scriptText);
  });

  it('falls back to gzip and then to the plain file', async () => {
    const gzip = servePublicFile(request({ 'accept-encoding': 'gzip' }), script, '/x.js');
    expect(gzip.headers.get('content-encoding')).toBe('gzip');
    expect(gunzipSync(await bytes(gzip)).toString()).toBe(scriptText);

    const plain = servePublicFile(request(), script, '/x.js');
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(plain.headers.get('content-length')).toBe(String(script.size));
    expect(plain.headers.get('accept-ranges')).toBe('bytes');
    expect((await bytes(plain)).toString()).toBe(scriptText);
  });

  it('does not compress files that are already compressed', () => {
    const response = servePublicFile(request({ 'accept-encoding': 'br' }), image, '/logo.png');

    expect(response.headers.get('content-encoding')).toBeNull();
    expect(response.headers.get('content-type')).toBe('image/png');
  });

  it('answers a matching validator with 304 and no body', async () => {
    const first = servePublicFile(request(), script, '/x.js');
    const etag = first.headers.get('etag')!;
    const lastModified = first.headers.get('last-modified')!;
    await first.body?.cancel();

    const byEtag = servePublicFile(request({ 'if-none-match': etag }), script, '/x.js');
    const byDate = servePublicFile(request({ 'if-modified-since': lastModified }), script, '/x.js');
    const changed = servePublicFile(request({ 'if-none-match': 'W/"other"' }), script, '/x.js');

    expect(etag).toMatch(/^W\/".+"$/);
    expect(byEtag.status).toBe(304);
    expect(byEtag.body).toBeNull();
    expect(byEtag.headers.get('etag')).toBe(etag);
    expect(byDate.status).toBe(304);
    expect(changed.status).toBe(200);
    await changed.body?.cancel();
  });

  it('serves a single byte range and refuses one past the end', async () => {
    const partial = servePublicFile(
      request({ 'accept-encoding': 'br', 'range': 'bytes=0-9' }),
      script,
      '/x.js',
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe(`bytes 0-9/${script.size}`);
    expect(partial.headers.get('content-encoding')).toBeNull();
    expect((await bytes(partial)).toString()).toBe(scriptText.slice(0, 10));

    const suffix = servePublicFile(request({ range: 'bytes=-5' }), script, '/x.js');
    expect(suffix.status).toBe(206);
    expect((await bytes(suffix)).toString()).toBe(scriptText.slice(-5));

    const beyond = servePublicFile(
      request({ range: `bytes=${script.size + 5}-` }),
      script,
      '/x.js',
    );
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('content-range')).toBe(`bytes */${script.size}`);
  });

  it('marks hashed SPA assets immutable and makes other files revalidate', async () => {
    const hashed = servePublicFile(request(), script, '/_spa/assets/index-abc123.js');
    const other = servePublicFile(request(), image, '/logo.png');

    expect(hashed.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(other.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    await hashed.body?.cancel();
    await other.body?.cancel();
  });

  it('answers HEAD with headers only', () => {
    const response = servePublicFile(request({}, 'HEAD'), script, '/x.js');

    expect(response.body).toBeNull();
    expect(response.headers.get('content-length')).toBe(String(script.size));
  });
});

describe('compressResponse', () => {
  it('compresses an HTML page the browser accepts gzip for', async () => {
    const html = '<!doctype html><html><body>' + 'shell '.repeat(500) + '</body></html>';
    const response = compressResponse(
      request({ 'accept-encoding': 'gzip' }),
      new Response(html, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'a=1' },
      }),
    );

    expect(response.headers.get('content-encoding')).toBe('gzip');
    expect(response.headers.get('set-cookie')).toBe('a=1');
    expect(gunzipSync(await bytes(response)).toString()).toBe(html);
  });

  it('leaves event streams and already encoded bodies alone', () => {
    const stream = new Response('data: x\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
    const encoded = new Response('x', {
      headers: { 'content-encoding': 'br', 'content-type': 'text/html' },
    });

    expect(compressResponse(request({ 'accept-encoding': 'br' }), stream)).toBe(stream);
    expect(compressResponse(request({ 'accept-encoding': 'br' }), encoded)).toBe(encoded);
  });
});
