/**
 * A logging reverse proxy between a bench device and its server, so the
 * `long` scenario can count what the device uploads:
 *
 *   bun scripts/bench/ccGatewayLatency/ingestProxy.ts --listen 3399 \
 *     --target http://localhost:3372 --out /tmp/cc-bench/ingest.jsonl
 *
 * Start `lh connect` with `LOBEHUB_SERVER=http://127.0.0.1:3399` and pass the
 * same file to the bench as `--ingest-log`. Every request is forwarded as is;
 * the log keeps sizes and, for `heteroIngest` / `heteroFinish`, the counts from
 * `ingestRequestStats` (snapshot modes, resyncs). Bodies and headers, including
 * the Authorization token, are never written. Buffering each request adds about
 * a millisecond per request locally, so run baseline and candidate through it
 * alike. It listens on loopback only unless `--host` says otherwise: anyone who
 * can reach it reaches the server behind it.
 */
import { appendFileSync } from 'node:fs';
import http from 'node:http';
import { parseArgs } from 'node:util';

import { type IngestLogRecord, ingestRequestStats } from './longAnswer';

const { values } = parseArgs({
  options: {
    host: { default: '127.0.0.1', type: 'string' },
    listen: { default: '3399', type: 'string' },
    out: { type: 'string' },
    target: { type: 'string' },
  },
});
if (!values.target || !values.out) {
  console.error('--target <server url> and --out <file> are required');
  process.exit(1);
}
const target = values.target.replace(/\/$/, '');
const outFile = values.out;

/** Hop-by-hop headers a proxy must not forward (RFC 9110 §7.6.1). */
const HOP_BY_HOP = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Device requests are small JSON; the cap keeps a stray client from filling memory. */
const MAX_BODY_BYTES = 64 * 1024 * 1024;

class BodyTooLargeError extends Error {}

const readBody = (req: http.IncomingMessage) =>
  new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      // Past the cap, drop the rest; the first reject settles the promise.
      if (size > MAX_BODY_BYTES) return reject(new BodyTooLargeError());
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

const server = http.createServer(async (req, res) => {
  const t = Date.now();
  const url = new URL(req.url ?? '/', target);
  try {
    const body = await readBody(req);
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (HOP_BY_HOP.has(name) || value === undefined) continue;
      headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    const upstream = await fetch(target + url.pathname + url.search, {
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
      headers,
      method: req.method,
      redirect: 'manual',
    });
    const responseBody = Buffer.from(await upstream.arrayBuffer());
    const responseHeaders: Record<string, string> = {};
    // fetch has already decoded the body, so its encoding and length no longer apply.
    upstream.headers.forEach((value, name) => {
      if (!HOP_BY_HOP.has(name) && name !== 'content-encoding') responseHeaders[name] = value;
    });
    res.writeHead(upstream.status, responseHeaders);
    res.end(responseBody);

    const record: IngestLogRecord = {
      method: req.method ?? 'GET',
      ms: Date.now() - t,
      path: url.pathname,
      reqBytes: body.length,
      resBytes: responseBody.length,
      status: upstream.status,
      t,
      ...ingestRequestStats(url.pathname, body.toString('utf8'), responseBody.toString('utf8')),
    };
    appendFileSync(outFile, `${JSON.stringify(record)}\n`);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      res.writeHead(413, { connection: 'close' }).end(() => req.destroy());
      return;
    }
    if (!res.headersSent) res.writeHead(502);
    res.end();
    console.error(`proxy ${req.method} ${url.pathname} failed:`, (error as Error).message);
  }
});
// Long polls (intervention responses, steer) hold a request for tens of seconds.
server.requestTimeout = 0;
server.listen(Number(values.listen), values.host, () =>
  console.log(`ingest proxy ${values.host}:${values.listen} -> ${target}, log ${outFile}`),
);
