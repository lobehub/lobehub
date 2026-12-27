import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  connectJson,
  helperSocketPath,
  type JsonLink,
  listenJson,
  MAX_LINE_BYTES,
  viewerSocketPath,
} from '../jsonSocket';

let dir: string;
let socketPath: string;
const servers: net.Server[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'jsock-'));
  socketPath = path.join(dir, 's.sock');
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  rmSync(dir, { force: true, recursive: true });
});

const next = <T>(link: JsonLink<T, unknown>) =>
  new Promise<T>((resolve) => link.onMessage(resolve));

const serve = async () => {
  const links: JsonLink<{ n: number }, { n: number }>[] = [];
  const accepted = new Promise<JsonLink<{ n: number }, { n: number }>>((resolve) => {
    void listenJson<{ n: number }, { n: number }>(socketPath, (link) => {
      links.push(link);
      resolve(link);
    }).then((server) => servers.push(server));
  });
  return { accepted, links };
};

describe('json socket', () => {
  it('round-trips messages both ways', async () => {
    const { accepted } = await serve();
    await new Promise((r) => setTimeout(r, 20));
    const client = await connectJson<{ n: number }, { n: number }>(socketPath);
    expect(client).toBeDefined();
    const server = await accepted;
    const atServer = next(server);
    client!.send({ n: 1 });
    expect(await atServer).toEqual({ n: 1 });
    const atClient = next(client!);
    server.send({ n: 2 });
    expect(await atClient).toEqual({ n: 2 });
    client!.close();
  });

  it('reports a closed peer', async () => {
    const { accepted } = await serve();
    await new Promise((r) => setTimeout(r, 20));
    const client = await connectJson(socketPath);
    const server = await accepted;
    const closed = new Promise<void>((resolve) => server.onClose(resolve));
    client!.close();
    await closed;
  });

  it('finds nobody on a missing socket', async () => {
    expect(await connectJson(path.join(dir, 'none.sock'), 200)).toBeUndefined();
  });

  it('takes over a socket file a dead helper left behind', async () => {
    writeFileSync(socketPath, '');
    const server = await listenJson(socketPath, () => {});
    servers.push(server);
    const client = await connectJson(socketPath);
    expect(client).toBeDefined();
    client!.close();
  });

  it('refuses to start a second helper on a live socket', async () => {
    servers.push(await listenJson(socketPath, () => {}));
    await expect(listenJson(socketPath, () => {})).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });

  it('cuts off a peer that never ends its line', async () => {
    const { accepted } = await serve();
    await new Promise((r) => setTimeout(r, 20));
    const client = await connectJson<unknown, string>(socketPath);
    const server = await accepted;
    const closed = new Promise<void>((resolve) => server.onClose(resolve));
    // Half a line past the limit, never terminated.
    const raw = client as unknown as { send: (m: string) => void };
    raw.send('x'.repeat(MAX_LINE_BYTES + 10));
    await closed;
    client!.close();
  });
});

describe('helperSocketPath', () => {
  it('lives in the user data folder', () => {
    expect(helperSocketPath('/Users/me/Library/Application Support/LobeHub')).toBe(
      '/Users/me/Library/Application Support/LobeHub/stream-helper/helper.sock',
    );
  });

  it('moves to the temp dir when the folder path is too long for a socket', () => {
    const long = `/tmp/${'x'.repeat(120)}`;
    const result = helperSocketPath(long);
    expect(result.startsWith(os.tmpdir())).toBe(true);
    expect(result).toBe(helperSocketPath(long));
    expect(Buffer.byteLength(result)).toBeLessThan(104);
  });

  it('keeps viewer.sock of two apps apart when both moved to the temp dir', () => {
    const one = viewerSocketPath(`/tmp/${'a'.repeat(120)}`);
    const other = viewerSocketPath(`/tmp/${'b'.repeat(120)}`);
    expect(one).not.toBe(other);
    expect(path.basename(one)).toBe('viewer.sock');
    expect(Buffer.byteLength(one)).toBeLessThan(104);
  });

  it('puts viewer.sock beside helper.sock, where the helper listens for viewer apps', () => {
    expect(viewerSocketPath('/Users/me/Library/Application Support/LobeHub')).toBe(
      '/Users/me/Library/Application Support/LobeHub/stream-helper/viewer.sock',
    );
  });
});
