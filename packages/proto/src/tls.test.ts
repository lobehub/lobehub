import { once } from 'node:events';
import { rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { type AddressInfo, connect as connectPlain } from 'node:net';
import path from 'node:path';
import { connect } from 'node:tls';

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type InternalTls, openInternalTls } from './tls';
import { createTestCa, createTlsDir, type Leaf, type TestCa, writeTls } from './tls.testHelper';

let ca: TestCa;
let other: TestCa;
const cleanups: (() => void)[] = [];

const open = (leaf: Leaf, ...roots: TestCa[]) => {
  const dir = createTlsDir(leaf, ...roots);
  const tls = openInternalTls(dir);
  cleanups.push(() => {
    tls.close();
    rmSync(dir, { recursive: true });
  });
  /** What a renewal does. */
  const renew = (next: Leaf, ...trusted: TestCa[]) => {
    writeTls(dir, next, ...trusted);
    expect(tls.reload()).toBe(true);
  };
  return { dir, renew, tls };
};

/** Returns the address by the name in the certificate. */
const serve = async (tls: InternalTls, listener: RequestListener) => {
  const server = tls.createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `https://localhost:${(server.address() as AddressInfo).port}`;
};

const whoCalls =
  (tls: InternalTls): RequestListener =>
  (request, response) =>
    response.end(`caller ${tls.callerOf(request.socket)}`);

const read = async (response: IncomingMessage) => {
  let text = '';
  for await (const chunk of response) text += chunk;
  return text;
};
const start = (url: string, options: RequestOptions) =>
  new Promise<IncomingMessage>((resolve, reject) => {
    httpsRequest(url, options, resolve).on('error', reject).end();
  });
/** As a caller that says whatever it likes. */
const callAs = async (url: string, leaf: Partial<Leaf>, headers = {}) =>
  read(await start(url, { agent: false, ca: [ca.pem, other.pem], headers, ...leaf }));

beforeAll(async () => {
  [ca, other] = await Promise.all([createTestCa(), createTestCa()]);
});
beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('who calls', () => {
  it('is only a service of the same environment', async () => {
    const { tls } = open(await ca.production('oidc'), ca);
    const url = await serve(tls, whoCalls(tls));
    const domain = 'lobehub.internal';

    await expect(callAs(url, await ca.production('lobehub'))).resolves.toBe('caller lobehub');
    for (const uris of [
      [`spiffe://staging.${domain}/lobehub`],
      [`spiffe://production.${domain}/lobehub`, `spiffe://production.${domain}/oidc`],
      [],
      [`spiffe://production.${domain}.example.com/lobehub`],
      [`https://production.${domain}/lobehub`],
      [`spiffe://production.${domain}/lobehub/x`],
      [`spiffe://production.${domain}/%6Cobehub`],
      // Node writes all names into one text, separated like this.
      [`x, URI:spiffe://production.${domain}/lobehub, y`],
      [`x", URI:spiffe://production.${domain}/lobehub, "y`],
    ])
      await expect(callAs(url, await ca.issue(uris)), uris.join(' ')).resolves.toBe(
        'caller undefined',
      );
  });

  it('is not what the request says', async () => {
    const { tls } = open(await ca.production('oidc'), ca);
    const url = await serve(tls, whoCalls(tls));
    const headers = {
      'authorization': 'Bearer token',
      'caller': 'lobehub',
      'x-forwarded-client-cert': 'URI=spiffe://production.lobehub.internal/lobehub',
    };

    await expect(callAs(url, await ca.production('market'), headers)).resolves.toBe(
      'caller market',
    );
  });

  it.each([
    ['no certificate', async () => ({}), 'PEER_DID_NOT_RETURN_A_CERTIFICATE'],
    [
      'a certificate of another root',
      () => other.production('lobehub'),
      'SELF_SIGNED_CERT_IN_CHAIN',
    ],
    [
      'a certificate that has expired',
      () => ca.issue(['spiffe://production.lobehub.internal/lobehub'], new Date(Date.now() - 1000)),
      'CERT_HAS_EXPIRED',
    ],
  ])('never reaches the server with %s', async (_, leaf, reason) => {
    const { tls } = open(await ca.production('oidc'), ca);
    const listener = vi.fn(whoCalls(tls));
    const url = await serve(tls, listener);

    await expect(callAs(url, await leaf(), { authorization: 'Bearer token' })).rejects.toThrow();
    expect(listener).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringMatching(`refused a connection from (::ffff:)?127\\.0\\.0\\.1: .*${reason}`),
      ),
    );
  });

  it('has a few seconds to say so', async () => {
    const { tls } = open(await ca.production('oidc'), ca);
    const { port } = new URL(await serve(tls, whoCalls(tls)));
    const silent = connectPlain(Number(port), '127.0.0.1');
    const since = Date.now();

    // It would hold the exit of the server.
    await once(silent.resume(), 'close');
    expect(Date.now() - since).toBeLessThan(8000);
  }, 10_000);

  // With a ticket, a caller would come back in after its root is gone.
  it('is asked for on every connection', async () => {
    const { tls } = open(await ca.production('oidc'), ca);
    const { port } = new URL(await serve(tls, whoCalls(tls)));
    const leaf = await ca.production('lobehub');
    const visit = async (session?: Buffer) => {
      const socket = connect({
        ...leaf,
        ca: ca.pem,
        host: '127.0.0.1',
        port: Number(port),
        servername: 'localhost',
        session,
      });
      let ticket: Buffer | undefined;
      socket.on('session', (it) => (ticket = it));
      await once(socket, 'secureConnect');
      const reused = socket.isSessionReused();
      socket.write('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
      socket.resume();
      await once(socket, 'close');
      return { reused, ticket };
    };

    const { ticket } = await visit();
    // Node.js always sends one. This server has to take none.
    expect(ticket).toBeDefined();
    expect((await visit(ticket)).reused).toBe(false);
  });
});

/** The two clients of this package. */
const clients = {
  agent: async (tls: InternalTls, url: string) => read(await start(url, { agent: tls.agent })),
  fetch: async (tls: InternalTls, url: string) => (await tls.fetch(url)).text(),
};

describe.each(Object.entries(clients))('a client with %s', (_, get) => {
  it('checks whom it has reached, also with a new certificate', async () => {
    const server = open(await ca.production('oidc'), ca, other);
    const url = await serve(server.tls, whoCalls(server.tls));
    const mine = open(await ca.production('lobehub'), ca);

    for (let round = 0; round < 2; round++) {
      await expect(get(mine.tls, url)).resolves.toBe('caller lobehub');
      await expect(get(mine.tls, url.replace('localhost', '127.0.0.1'))).rejects.toThrow();
      mine.renew(await ca.production('lobehub'), ca);
    }

    const stranger = open(await other.production('lobehub'), other);
    await expect(get(stranger.tls, url)).rejects.toThrow();
  });

  // A self-hosted server may have this for a mail or a storage service of its own.
  it('does so when others are not checked', async () => {
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    const server = open(await other.production('oidc'), ca, other);
    const listener = vi.fn(whoCalls(server.tls));
    const url = await serve(server.tls, listener);
    const mine = open(await ca.production('lobehub'), ca);

    await expect(get(mine.tls, url)).rejects.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});

it('changes certificates and roots without interrupting a stream', async () => {
  const server = open(await ca.production('oidc'), ca);
  const mine = open(await ca.production('lobehub'), ca);
  const streams: ServerResponse[] = [];
  const url = await serve(server.tls, (request, response) => {
    if (request.url !== '/stream') return whoCalls(server.tls)(request, response);
    streams.push(response);
    response.write('begin\n');
  });
  const received: string[] = ['', ''];
  const ends = [
    start(`${url}/stream`, { agent: mine.tls.agent }).then(async (response) => {
      for await (const chunk of response) received[0] += chunk;
    }),
    mine.tls.fetch(`${url}/stream`).then(async ({ body }) => {
      for await (const chunk of body as unknown as AsyncIterable<Uint8Array>)
        received[1] += Buffer.from(chunk).toString();
    }),
  ];
  const works = async (when: string) => {
    for (const get of Object.values(clients))
      await expect(get(mine.tls, url), when).resolves.toBe('caller lobehub');
    for (const it of streams) it.write(`${when}\n`);
    await vi.waitFor(() => {
      for (const it of received) expect(it).toContain(when);
    });
  };

  await vi.waitFor(() => expect(streams).toHaveLength(2));
  // The order in which a deployment replaces its root. One side is always first.
  server.renew(await ca.production('oidc'), ca, other);
  await works('the server trusts both');
  mine.renew(await ca.production('lobehub'), ca, other);
  await works('both trust both');
  server.renew(await other.production('oidc'), ca, other);
  await works('the server has a certificate of the new root');
  mine.renew(await other.production('lobehub'), ca, other);
  await works('both have a certificate of the new root');
  server.renew(await other.production('oidc'), other);
  mine.renew(await other.production('lobehub'), other);
  await works('the old root is gone');
  await expect(callAs(url, await ca.production('lobehub'))).rejects.toThrow();

  for (const it of streams) it.end('end');
  await Promise.all(ends);
  for (const it of received) expect(it).toMatch(/^begin\n[\S\s]*end$/);
});

describe('the files', () => {
  it.each<[string, (dir: string) => Promise<void> | void]>([
    ['are missing', (dir) => rmSync(path.join(dir, 'tls.key'))],
    [
      'have another key',
      async (dir) => writeFileSync(path.join(dir, 'tls.key'), (await ca.production('oidc')).key),
    ],
    ['have no root', (dir) => writeFileSync(path.join(dir, 'ca.crt'), '')],
    [
      'have half a root',
      (dir) => writeFileSync(path.join(dir, 'ca.crt'), `${ca.pem}\n${other.pem.slice(0, 300)}`),
    ],
    [
      'have half a certificate behind their own',
      async (dir) => {
        const { cert, key } = await ca.production('oidc');
        const damaged = ca.pem.replace(/\n.{20}/, '\n');
        writeTls(dir, { cert: `${cert}\n${damaged}`, key }, ca);
      },
    ],
    [
      'are not valid yet',
      async (dir) => {
        const uris = ['spiffe://production.lobehub.internal/oidc'];
        const [from, to] = [1, 2].map((hours) => new Date(Date.now() + hours * 3_600_000));
        writeTls(dir, await ca.issue(uris, to, from), ca);
      },
    ],
    ['name nobody', async (dir) => writeTls(dir, await ca.issue([]), ca)],
    [
      'have expired',
      async (dir) =>
        writeTls(
          dir,
          await ca.issue(
            ['spiffe://production.lobehub.internal/oidc'],
            new Date(Date.now() - 1000),
          ),
          ca,
        ),
    ],
  ])('stop the start when they %s, and later do not', async (_, damage) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mine = open(await ca.production('lobehub'), ca);
    const server = open(await ca.production('oidc'), ca);
    const url = await serve(server.tls, whoCalls(server.tls));
    const { notAfter } = server.tls;
    await damage(server.dir);

    expect(() => openInternalTls(server.dir)).toThrow('INTERNAL_TLS_DIR');
    expect(server.tls.reload()).toBe(false);
    expect(server.tls).toMatchObject({ notAfter, reloadFailures: 1 });
    expect(logged).toHaveBeenCalledTimes(1);
    await expect(clients.fetch(mine.tls, url)).resolves.toBe('caller lobehub');
  });

  it('are read again every minute', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { dir, tls } = open(await ca.production('oidc'), ca);
    const notAfter = new Date(Math.floor(Date.now() / 1000) * 1000 + 3_600_000);
    writeTls(dir, await ca.issue(['spiffe://staging.lobehub.internal/oidc'], notAfter), ca);

    vi.advanceTimersByTime(59_000);
    expect(tls.identity.environment).toBe('production');
    vi.advanceTimersByTime(1000);
    expect(tls).toMatchObject({
      identity: { environment: 'staging', service: 'oidc' },
      notAfter: notAfter.getTime(),
    });
  });
});
