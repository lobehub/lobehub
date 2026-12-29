import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createLocalTermClient,
  LOCAL_TERM_PROTOCOL_VERSION,
  LocalTermError,
  readTrustedHostState,
  resolveLocalTermHome,
} from '../localTerm';

const TOKEN = 'secret-token';

let home: string;
let server: net.Server | undefined;
/** Every request line the fake host received. */
let received: Record<string, unknown>[];

/** A fake term host answering like `apps/cli/src/term/host.ts`. */
const startHost = async (answer: (request: Record<string, unknown>) => unknown) => {
  const endpoint = path.join(home, 'term-test.sock');
  server = net.createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      const request = JSON.parse(buffer.slice(0, newline));
      received.push(request);
      socket.end(`${JSON.stringify(answer(request))}\n`);
    });
  });
  await new Promise<void>((resolve) => server!.listen(endpoint, resolve));
  fs.writeFileSync(
    path.join(home, 'term.json'),
    JSON.stringify({ endpoint, pid: 1, token: TOKEN }),
    {
      mode: 0o600,
    },
  );
  return endpoint;
};

const sessions = [
  { name: 'sudo-test', pid: 77, status: 'running' },
  { name: 'done', pid: 78, status: 'exited' },
];

const listHost = (request: Record<string, unknown>) =>
  request.op === 'list'
    ? { ok: true, result: { host: {}, sessions } }
    : { ok: true, result: { cursor: 1, name: request.name } };

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-'));
  fs.chmodSync(home, 0o700);
  received = [];
});

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  fs.rmSync(home, { force: true, recursive: true });
});

const client = () => createLocalTermClient({ home: () => home });

describe.skipIf(process.platform === 'win32')('local `lh term` client', () => {
  it('finds a running session by name with the token and protocol version', async () => {
    await startHost(listHost);

    await expect(client().findSession('sudo-test')).resolves.toEqual({
      name: 'sudo-test',
      pid: 77,
      status: 'running',
    });
    expect(received).toEqual([{ op: 'list', token: TOKEN, version: LOCAL_TERM_PROTOCOL_VERSION }]);
  });

  it('says a missing or exited session apart', async () => {
    await startHost(listHost);

    await expect(client().findSession('nope')).rejects.toMatchObject({ code: 'not_found' });
    await expect(client().findSession('done')).rejects.toMatchObject({ code: 'not_running' });
    // Not a valid session name: never asks the host.
    await expect(client().findSession('../x')).rejects.toMatchObject({ code: 'not_found' });
    expect(received).toHaveLength(2);
  });

  it('sends text and Enter as `send` requests', async () => {
    await startHost(listHost);

    await client().send('sudo-test', { text: 'pw' });
    await client().send('sudo-test', { enter: true });
    expect(received).toEqual([
      { name: 'sudo-test', op: 'send', text: 'pw', token: TOKEN, version: 1 },
      { enter: true, name: 'sudo-test', op: 'send', token: TOKEN, version: 1 },
    ]);
  });

  it('passes on the host refusing a request', async () => {
    await startHost(() => ({
      code: 'not_running',
      error: 'Session "sudo-test" has exited.',
      ok: false,
    }));

    await expect(client().send('sudo-test', { enter: true })).rejects.toMatchObject({
      code: 'not_running',
      message: 'The `lh term` host refused: Session "sudo-test" has exited.',
    });
  });

  it('reports a host that is not running', async () => {
    await expect(client().findSession('sudo-test')).rejects.toMatchObject({
      code: 'host_unavailable',
      message: 'No `lh term` host is running on this machine.',
    });

    // A state file left behind by a host that is gone.
    const endpoint = await startHost(listHost);
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
    fs.rmSync(endpoint, { force: true });
    await expect(client().findSession('sudo-test')).rejects.toBeInstanceOf(LocalTermError);
  });

  it('does not trust a state file or home that another account could have written', async () => {
    await startHost(listHost);
    const state = path.join(home, 'term.json');

    fs.chmodSync(state, 0o644);
    expect(() => readTrustedHostState(home)).toThrow(/not a private file/);
    fs.chmodSync(state, 0o600);

    fs.chmodSync(home, 0o777);
    expect(() => readTrustedHostState(home)).toThrow(/writable by other users/);
    fs.chmodSync(home, 0o700);

    expect(() => readTrustedHostState(home, (process.getuid?.() ?? 0) + 1)).toThrow(LocalTermError);
    expect(readTrustedHostState(home).token).toBe(TOKEN);
  });

  it('does not send to an endpoint that is not a socket', async () => {
    const endpoint = path.join(home, 'not-a-socket');
    fs.writeFileSync(endpoint, '');
    fs.writeFileSync(path.join(home, 'term.json'), JSON.stringify({ endpoint, token: TOKEN }), {
      mode: 0o600,
    });
    expect(() => readTrustedHostState(home)).toThrow(/socket is not owned/);
  });
});

describe('resolveLocalTermHome', () => {
  it('is ~/.lobehub unless LOBEHUB_CLI_HOME names another directory under home', () => {
    expect(resolveLocalTermHome({})).toBe(path.join(os.homedir(), '.lobehub'));
    expect(resolveLocalTermHome({ LOBEHUB_CLI_HOME: ' .lobehub-dev ' })).toBe(
      path.join(os.homedir(), '.lobehub-dev'),
    );
  });
});
