import http from 'node:http';
import net from 'node:net';

import type * as SsrfModule from '@lobechat/ssrf-safe-fetch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type EgressProxy, startEgressProxy } from './egressProxy';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ default: { lookup } }));
// One name counts as public, so that the way out can be tested against a local server.
vi.mock('@lobechat/ssrf-safe-fetch', async (importOriginal) => {
  const actual = await importOriginal<typeof SsrfModule>();
  return {
    ...actual,
    validateSsrfAddress: (...args: Parameters<typeof actual.validateSsrfAddress>) =>
      args[2] === 'public.test' ? undefined : actual.validateSsrfAddress(...args),
  };
});

let proxy: EgressProxy;
let target: http.Server;
let targetPort: number;
const received: http.IncomingHttpHeaders[] = [];

beforeEach(async () => {
  received.length = 0;
  lookup.mockResolvedValue([{ address: '127.0.0.1' }]);
  target = http.createServer((request, response) => {
    received.push(request.headers);
    response.end('reached');
  });
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
  targetPort = (target.address() as net.AddressInfo).port;
  proxy = await startEgressProxy();
});
afterEach(() => {
  proxy.close();
  target.close();
});

const get = (url: string) =>
  new Promise<{ body: string; status?: number }>((resolve, reject) => {
    http
      .get(
        { headers: { 'proxy-authorization': 'x' }, host: '127.0.0.1', path: url, port: proxy.port },
        (answer) => {
          let body = '';
          answer.on('data', (chunk) => (body += chunk));
          answer.on('end', () => resolve({ body, status: answer.statusCode }));
        },
      )
      .on('error', reject);
  });

const connect = (authority: string) =>
  new Promise<string>((resolve, reject) => {
    const socket = net.connect(proxy.port, '127.0.0.1', () =>
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nhost: ${authority}\r\n\r\n`),
    );
    socket.once('data', (chunk) => {
      resolve(String(chunk).split('\r\n')[0]);
      socket.destroy();
    });
    socket.on('error', reject);
  });

describe('startEgressProxy', () => {
  it('carries a request to a public address, without the proxy headers', async () => {
    expect(await get(`http://public.test:${targetPort}/a?b=1`)).toEqual({
      body: 'reached',
      status: 200,
    });
    expect(received[0]).toMatchObject({ host: `public.test:${targetPort}` });
    expect(received[0]).not.toHaveProperty('proxy-authorization');
    expect(await connect(`public.test:${targetPort}`)).toContain('200');
  });

  it('refuses the machine itself, its network and its metadata service', async () => {
    for (const host of [
      '127.0.0.1',
      '169.254.169.254',
      '10.0.0.5',
      '192.168.1.1',
      '[::1]',
      '[fd00:ec2::254]',
    ]) {
      expect((await get(`http://${host}:${targetPort}/`)).status).toBe(403);
      expect(await connect(`${host}:${targetPort}`)).toContain('403');
    }
    expect(received).toEqual([]);
  });

  it('refuses a public-looking name with any answer inside the network', async () => {
    lookup.mockResolvedValue([{ address: '93.184.216.34' }, { address: '169.254.169.254' }]);

    expect((await get(`http://rebind.test:${targetPort}/`)).status).toBe(403);
    expect(await connect(`rebind.test:${targetPort}`)).toContain('403');
  });

  it('refuses the mail ports', async () => {
    for (const port of [25, 465, 587])
      expect(await connect(`public.test:${port}`)).toContain('403');
  });
});
