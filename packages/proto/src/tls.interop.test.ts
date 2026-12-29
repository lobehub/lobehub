import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { get, type RequestOptions } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import type { EphemeralKeyInfo, TLSSocket } from 'node:tls';

import { connectNodeAdapter } from '@connectrpc/connect-node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createGoClient } from './client';
import { HostService } from './gen/lobehub/agentruntime/v1/host_pb';
import { AccessService } from './gen/lobehub/internal/v1/access_pb';
import { openInternalTls } from './tls';
import { createTestCa, createTlsDir, type Leaf, writeTls } from './tls.testHelper';

/** `go -C go build -o … ./pkg/mtls/mtlstest/peer`. The Go workflow has it. */
const { INTERNAL_TLS_PEER: peer } = process.env;

const cleanups: (() => unknown)[] = [];
beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

describe.skipIf(!peer)('a service in Go', { timeout: 20_000 }, () => {
  const setUp = async () => {
    const ca = await createTestCa();
    const mainDir = createTlsDir(await ca.production('lobehub'), ca);
    const goDir = createTlsDir(await ca.production('agent-runtime'), ca);
    const main = openInternalTls(mainDir);
    cleanups.push(main.close);

    /** Writes to every tool that is still running. */
    const running = new Set<(line: string | undefined) => void>();
    let socket: Socket;
    const answer = connectNodeAdapter({
      routes: (router) =>
        router.service(HostService, {
          async *executeTool({ apiName }) {
            const progress = (content: string) =>
              ({ kind: { case: 'progress', value: { content } } }) as const;
            yield progress(`caller ${main.callerOf(socket)}`);
            if (apiName !== 'long') return;
            const lines: (string | undefined)[] = [];
            let wake = () => {};
            const write = (line: string | undefined) => {
              lines.push(line);
              wake();
            };
            running.add(write);
            while (true) {
              if (lines.length === 0) await new Promise<void>((resolve) => (wake = resolve));
              const line = lines.shift();
              if (line === undefined) return;
              yield progress(line);
            }
          },
        }),
    });
    const server = main.createServer((request, response) => {
      socket = request.socket;
      answer(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => {
      server.closeAllConnections();
      server.close();
    });

    const child = spawn(peer!, {
      env: {
        ...process.env,
        HOST_URL: `https://localhost:${(server.address() as AddressInfo).port}`,
        INTERNAL_TLS_DIR: goDir,
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    cleanups.push(async () => {
      child.stdin.end();
      await once(child, 'exit');
    });
    const [port] = await once(child.stdout, 'data');
    const baseUrl = `https://localhost:${String(port).trim()}`;

    /** What a renewal does, on either side. */
    const renewMain = async (leaf: Leaf, ...roots: (typeof ca)[]) => {
      writeTls(mainDir, leaf, ...roots);
      expect(main.reload()).toBe(true);
    };
    const renewGo = async (leaf: Leaf, ...roots: (typeof ca)[]) => {
      writeTls(goDir, leaf, ...roots);
      const response = await main.fetch(`${baseUrl}/reload`, { method: 'POST' });
      expect(await response.text()).toBe('');
      expect(response.status).toBe(200);
    };
    const execute = async (tool: string) => main.fetch(`${baseUrl}/execute?api=${tool}`);
    return { baseUrl, ca, execute, main, renewGo, renewMain, running };
  };

  it('and one in Node know each other, and nobody else', async () => {
    const { baseUrl, ca, execute, main } = await setUp();

    await expect(
      createGoClient(AccessService, { baseUrl, tls: main }).getAccessTable({}),
    ).resolves.toMatchObject({ environment: 'production', service: 'agent-runtime' });
    expect(await (await execute('short')).text()).toBe('caller agent-runtime\n');

    const callAs = (leaf: Partial<Leaf>) =>
      new Promise<number | undefined>((resolve, reject) => {
        const options: RequestOptions = {
          agent: false,
          ca: ca.pem,
          headers: { authorization: 'Bearer token', caller: 'lobehub' },
          ...leaf,
        };
        get(`${baseUrl}/execute`, options, (response) => {
          response.resume();
          resolve(response.statusCode);
        }).on('error', reject);
      });
    const domain = 'lobehub.internal/lobehub';
    expect(await callAs(await ca.production('market'))).toBe(403);
    expect(await callAs(await ca.issue([`spiffe://staging.${domain}`]))).toBe(401);
    expect(
      await callAs(await ca.issue([`spiffe://production.${domain}`, `spiffe://staging.${domain}`])),
    ).toBe(401);
    await expect(callAs({})).rejects.toThrow();
    await expect(callAs(await (await createTestCa()).production('lobehub'))).rejects.toThrow();
  });

  // Traffic that somebody records today stays secret from a quantum computer. It is what both
  // choose by themselves, and an update of either could change that.
  it('agrees on keys with ML-KEM in both directions', async () => {
    const { baseUrl, main } = await setUp();
    const socket = await new Promise<TLSSocket>((resolve, reject) => {
      get(`${baseUrl}/curves`, { agent: main.agent }, (response) => {
        resolve(response.socket as TLSSocket);
        response.resume();
      }).on('error', reject);
    });

    // Node.js 24.16 does not know the name. What Go says below is the same connection.
    expect(['X25519MLKEM768', undefined]).toContain(
      (socket.getEphemeralKeyInfo() as EphemeralKeyInfo).name,
    );
    expect(await (await main.fetch(`${baseUrl}/curves`)).text()).toBe(
      'X25519MLKEM768 X25519MLKEM768\n',
    );
  });

  it('keeps a stream through both while certificates and roots change', async () => {
    const { ca, execute, renewGo, renewMain, running } = await setUp();
    const next = await createTestCa();

    let received = '';
    const { body } = await execute('long');
    const end = (async () => {
      for await (const chunk of body as unknown as AsyncIterable<Uint8Array>)
        received += Buffer.from(chunk).toString();
    })();
    const works = async (when: string) => {
      expect(await (await execute('short')).text(), when).toBe('caller agent-runtime\n');
      for (const write of running) write(when);
      await vi.waitFor(() => expect(received).toContain(when));
    };
    await vi.waitFor(() => expect(running.size).toBe(1));

    await works('nothing has changed');
    await renewGo(await ca.production('agent-runtime'), ca, next);
    await renewMain(await ca.production('lobehub'), ca, next);
    await works('both trust both roots');
    await renewMain(await next.production('lobehub'), ca, next);
    await works('Node has a certificate of the new root');
    await renewGo(await next.production('agent-runtime'), ca, next);
    await works('both have a certificate of the new root');
    await renewMain(await next.production('lobehub'), next);
    await renewGo(await next.production('agent-runtime'), next);
    await works('the old root is gone');

    // Node lets Go in no more. Go may notice only when it writes to the closed connection.
    await renewGo(await ca.production('agent-runtime'), next);
    expect(await (await execute('short')).text()).toMatch(/^unavailable /);

    for (const write of running) write('last');
    await vi.waitFor(() => expect(received).toContain('last'));
    for (const write of running) write(undefined);
    await end;
  });
});
