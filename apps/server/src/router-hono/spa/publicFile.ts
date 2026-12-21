import { createReadStream } from 'node:fs';
import { pipeline, Readable, type Transform } from 'node:stream';
import { constants, createBrotliCompress, createGzip } from 'node:zlib';

import { getMimeType, mimes } from 'hono/utils/mime';

export interface PublicFile {
  filePath: string;
  mtimeMs: number;
  size: number;
}

type Encoding = 'br' | 'gzip';

const PUBLIC_FILE_MIMES = {
  ...mimes,
  md: 'text/markdown; charset=utf-8',
  webmanifest: 'application/manifest+json',
};

const COMPRESSIBLE_TYPE =
  /^(?:text\/(?!event-stream)|application\/(?:javascript|json|manifest\+json|wasm|xml)|image\/svg\+xml)/i;
const MIN_COMPRESS_BYTES = 1024;
const HASHED_ASSET = /^\/_spa[^/]*\/assets\//;

const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'public, max-age=0, must-revalidate';

const pickEncoding = (acceptEncoding: string | null): Encoding | undefined => {
  if (!acceptEncoding) return;
  const accepted = new Set(
    acceptEncoding
      .split(',')
      .map((item) => item.trim().split(';'))
      .filter(([, ...params]) => !params.some((param) => /^\s*q=0(?:\.0*)?\s*$/.test(param)))
      .map(([name]) => name.trim().toLowerCase()),
  );
  if (accepted.has('br')) return 'br';
  if (accepted.has('gzip')) return 'gzip';
};

/** `flushEachChunk` hands every source chunk to the client as it arrives (streamed shells). */
const createEncoder = (encoding: Encoding, flushEachChunk: boolean): Transform =>
  encoding === 'br'
    ? createBrotliCompress({
        ...(flushEachChunk && { flush: constants.BROTLI_OPERATION_FLUSH }),
        params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
      })
    : createGzip(flushEachChunk ? { flush: constants.Z_SYNC_FLUSH } : undefined);

const encode = (source: Readable, encoding: Encoding, flushEachChunk = false) => {
  const encoder = createEncoder(encoding, flushEachChunk);
  pipeline(source, encoder, () => {});
  return Readable.toWeb(encoder) as ReadableStream<Uint8Array>;
};

const parseRange = (header: string | null, size: number) => {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start > end || start >= size ? ('unsatisfiable' as const) : { end, start };
};

const isFresh = (request: Request, etag: string, lastModified: Date) => {
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch) {
    return ifNoneMatch.split(',').some((tag) => {
      const value = tag.trim();
      return value === '*' || value === etag || `W/${value}` === etag;
    });
  }
  const ifModifiedSince = Date.parse(request.headers.get('if-modified-since') ?? '');
  return !Number.isNaN(ifModifiedSince) && ifModifiedSince >= lastModified.getTime();
};

export const servePublicFile = (request: Request, file: PublicFile, pathname: string) => {
  const contentType = getMimeType(file.filePath, PUBLIC_FILE_MIMES) || 'application/octet-stream';
  const lastModified = new Date(Math.floor(file.mtimeMs / 1000) * 1000);
  const etag = `W/"${file.size.toString(16)}-${Math.floor(file.mtimeMs).toString(16)}"`;
  const compressible = COMPRESSIBLE_TYPE.test(contentType) && file.size >= MIN_COMPRESS_BYTES;

  const headers = new Headers({
    'accept-ranges': 'bytes',
    'cache-control': HASHED_ASSET.test(pathname) ? IMMUTABLE : REVALIDATE,
    'content-type': contentType,
    'etag': etag,
    'last-modified': lastModified.toUTCString(),
  });
  if (compressible) headers.set('vary', 'Accept-Encoding');

  if (isFresh(request, etag, lastModified)) return new Response(null, { headers, status: 304 });

  const range =
    request.method === 'GET' ? parseRange(request.headers.get('range'), file.size) : undefined;
  if (range === 'unsatisfiable') {
    headers.set('content-range', `bytes */${file.size}`);
    return new Response(null, { headers, status: 416 });
  }
  if (range) {
    headers.set('content-length', String(range.end - range.start + 1));
    headers.set('content-range', `bytes ${range.start}-${range.end}/${file.size}`);
    return new Response(
      Readable.toWeb(createReadStream(file.filePath, range)) as ReadableStream<Uint8Array>,
      { headers, status: 206 },
    );
  }

  const encoding = compressible ? pickEncoding(request.headers.get('accept-encoding')) : undefined;
  if (request.method === 'HEAD') {
    if (!encoding) headers.set('content-length', String(file.size));
    else headers.set('content-encoding', encoding);
    return new Response(null, { headers });
  }
  if (encoding) {
    headers.set('content-encoding', encoding);
    return new Response(encode(createReadStream(file.filePath), encoding), { headers });
  }

  headers.set('content-length', String(file.size));
  return new Response(
    Readable.toWeb(createReadStream(file.filePath)) as ReadableStream<Uint8Array>,
    {
      headers,
    },
  );
};

export const compressResponse = (request: Request, response: Response) => {
  if (!response.body || response.headers.has('content-encoding')) return response;
  if (!COMPRESSIBLE_TYPE.test(response.headers.get('content-type') ?? '')) return response;
  const encoding = pickEncoding(request.headers.get('accept-encoding'));
  if (!encoding) return response;

  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.set('content-encoding', encoding);
  headers.append('vary', 'Accept-Encoding');
  // Shells stream: the head must reach the browser before the bootstrap settles.
  return new Response(encode(Readable.fromWeb(response.body), encoding, true), {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
};
