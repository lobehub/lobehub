import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Errno } from '../errno';
import { FsFileType } from '../generated/rbep/v1/fs_pb';
import { StatusCode } from '../generated/rbep/v1/session_pb';
import { ExecutorServer } from '../server';
import { TestClient } from './client';

let root: string;
const server = () =>
  new ExecutorServer({
    checkToken: (token) => token.length === 1 && token[0] === 1,
    exec: { termGraceMs: 100 },
    fs: { resolveRoot: (bytes) => path.join(root, Buffer.from(bytes).toString()), resumeMs: 5000 },
    implementation: { name: 'test-server', version: '0' },
  });

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'executor-'));
});
afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

describe('session', () => {
  it('grants only the capabilities both sides have', async () => {
    const client = new TestClient(server());
    const welcome = await client.hello(['exec', 'fs', 'exec.hold', 'secure.e2e']);
    expect(welcome.capabilities.sort()).toEqual(['exec', 'fs']);
    expect(welcome.maxFrameBytes).toBeGreaterThanOrEqual(1024 * 1024);
  });

  it('refuses a session whose token does not match', async () => {
    const client = new TestClient(server());
    await expect(client.hello(['exec'], new Uint8Array([2]))).rejects.toThrow(/token/);
    expect(client.ended).toBe(true);
  });

  it('ends the session on a frame larger than its limit', async () => {
    const client = new TestClient(server());
    await client.hello(['exec']);
    const header = Buffer.alloc(4);
    header.writeUInt32BE(64 * 1024 * 1024);
    client.session.data(header);
    const close = await client.until(0, (f) => f.body.case === 'close');
    expect(close.body.case === 'close' && close.body.value.code).toBe(StatusCode.INVALID);
  });
});

describe('exec', () => {
  it('runs a command and reports its output and exit code', async () => {
    const client = new TestClient(server());
    await client.hello(['exec']);
    const id = client.open({
      case: 'open',
      value: {
        kind: {
          case: 'exec',
          value: { argv: ['sh', '-c', 'echo out; echo err >&2; exit 3'], cwd: root },
        },
      },
    });
    const exited = await client.until(
      id,
      (f) => f.body.case === 'execOutput' && f.body.value.body.case === 'exited',
    );
    expect(exited.body.case === 'execOutput' && exited.body.value.body.value).toMatchObject({
      status: { case: 'code', value: 3 },
    });
    expect(client.output(id)).toContain('out');
    expect(client.output(id)).toContain('err');
    const close = await client.until(id, (f) => f.body.case === 'close');
    expect(close.body.case === 'close' && close.body.value.code).toBe(StatusCode.OK);
  });

  it('feeds stdin and closes it', async () => {
    const client = new TestClient(server());
    await client.hello(['exec']);
    const id = client.open({
      case: 'open',
      value: { kind: { case: 'exec', value: { argv: ['cat'], cwd: root } } },
    });
    client.send(id, {
      case: 'execInput',
      value: { body: { case: 'stdin', value: Buffer.from('hello\n') } },
    });
    client.send(id, { case: 'execInput', value: { body: { case: 'stdinEof', value: true } } });
    await client.until(id, (f) => f.body.case === 'close');
    expect(client.output(id)).toBe('hello\n');
  });

  it('reports a signal only when one ended the process', async () => {
    const client = new TestClient(server());
    await client.hello(['exec', 'exec.signals.posix', 'exec.pgroup']);
    const id = client.open({
      case: 'open',
      value: { kind: { case: 'exec', value: { argv: ['sleep', '30'], cwd: root } } },
    });
    await client.until(
      id,
      (f) => f.body.case === 'execOutput' && f.body.value.body.case === 'started',
    );
    client.send(id, { case: 'execInput', value: { body: { case: 'signal', value: 'NOSUCH' } } });
    await client.until(
      id,
      (f) => f.body.case === 'execOutput' && f.body.value.body.case === 'signalUnsupported',
    );
    client.send(id, { case: 'execInput', value: { body: { case: 'signal', value: 'TERM' } } });
    const exited = await client.until(
      id,
      (f) => f.body.case === 'execOutput' && f.body.value.body.case === 'exited',
    );
    expect(exited.body.case === 'execOutput' && exited.body.value.body.value).toMatchObject({
      status: { case: 'signal', value: 'TERM' },
    });
  });

  it('refuses a command that cannot start', async () => {
    const client = new TestClient(server());
    await client.hello(['exec']);
    const id = client.open({
      case: 'open',
      value: { kind: { case: 'exec', value: { argv: ['no-such-command-xyz'], cwd: root } } },
    });
    const close = await client.until(id, (f) => f.body.case === 'close');
    expect(close.body.case === 'close' && close.body.value.code).toBe(StatusCode.NOT_FOUND);
  });

  it('waits for credit before sending more output', async () => {
    const client = new TestClient(server(), false);
    await client.hello(['exec']);
    const id = client.open({
      case: 'open',
      value: {
        kind: {
          case: 'exec',
          value: { argv: ['head', '-c', String(8 * 1024 * 1024), '/dev/zero'], cwd: root },
        },
      },
    });
    await client.until(
      id,
      (f) => f.body.case === 'execOutput' && f.body.value.body.case === 'stdout',
    );
    await new Promise((r) => setTimeout(r, 300));
    const sent = () => client.output(id).length;
    // The session window is twice the client's frame limit (1 MiB).
    expect(sent()).toBeLessThanOrEqual(2 * 1024 * 1024);
    const before = sent();
    client.send(id, { case: 'credit', value: { bytes: BigInt(8 * 1024 * 1024) } });
    client.send(0, { case: 'credit', value: { bytes: BigInt(8 * 1024 * 1024) } });
    await client.until(id, (f) => f.body.case === 'close', 10_000);
    expect(before).toBeLessThan(8 * 1024 * 1024);
    expect(sent()).toBe(8 * 1024 * 1024);
  });
});

describe('fs', () => {
  const mount = async (client: TestClient, resume?: Uint8Array, readOnly = false) => {
    const id = client.open({
      case: 'open',
      value: {
        kind: {
          case: 'fs',
          value: { readOnly, resume: resume ?? new Uint8Array(), root: Buffer.from('') },
        },
      },
    });
    const first = await client.until(
      id,
      (f) => f.body.case === 'fsResponse' || f.body.case === 'close',
    );
    if (first.body.case !== 'fsResponse' || first.body.value.body.case !== 'mounted') {
      throw new Error(`not mounted: ${JSON.stringify(first.body.value)}`);
    }
    return { id, mounted: first.body.value.body.value };
  };

  it('looks up, reads and writes files by inode', async () => {
    await writeFile(path.join(root, 'a.txt'), 'hello world');
    const client = new TestClient(server());
    await client.hello(['fs', 'fs.write']);
    const { id, mounted } = await mount(client);
    expect(mounted.root?.ino).toBe(1n);
    expect(mounted.maxIoBytes).toBeGreaterThan(0);

    const entry = await client.fs(id, {
      case: 'lookup',
      value: { name: Buffer.from('a.txt'), parent: 1n },
    });
    expect(entry.case).toBe('entry');
    const ino = entry.case === 'entry' ? entry.value.attr!.ino : 0n;
    expect(entry.case === 'entry' && entry.value.attr!.kind).toBe(FsFileType.REGULAR);

    const opened = await client.fs(id, { case: 'open', value: { flags: 2, ino } });
    const fh = opened.case === 'opened' ? opened.value.fh : 0n;
    const data = await client.fs(id, { case: 'read', value: { fh, ino, offset: 6n, size: 100 } });
    expect(data.case === 'data' && Buffer.from(data.value.data).toString()).toBe('world');
    expect(data.case === 'data' && data.value.eof).toBe(true);

    await client.fs(id, {
      case: 'write',
      value: { data: Buffer.from('WORLD'), fh, ino, offset: 6n },
    });
    await client.fs(id, { case: 'release', value: { fh, ino } });
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('hello WORLD');

    const again = await client.fs(id, { case: 'release', value: { fh, ino } });
    expect(again.case === 'error' && again.value.errno).toBe(Errno.EBADF);
  });

  // ROOT CAUSE:
  //
  // If the client accepted larger frames than the server, max_io_bytes
  // followed the client's limit alone, so a write request larger than the
  // server's own limit ended the session.
  //
  // The fix keeps max_io_bytes within both limits.
  it('keeps max_io_bytes within both frame limits', async () => {
    const client = new TestClient(server());
    await client.hello(['fs'], new Uint8Array([1]), 16 * 1024 * 1024);
    const { mounted } = await mount(client, undefined, true);
    expect(mounted.maxIoBytes).toBeLessThan(1024 * 1024);
  });

  it('gives two names of one file the same inode', async () => {
    await writeFile(path.join(root, 'a'), 'x');
    const client = new TestClient(server());
    await client.hello(['fs', 'fs.write', 'fs.link']);
    const { id } = await mount(client);
    const a = await client.fs(id, {
      case: 'lookup',
      value: { name: Buffer.from('a'), parent: 1n },
    });
    const ino = a.case === 'entry' ? a.value.attr!.ino : 0n;
    const b = await client.fs(id, {
      case: 'link',
      value: { ino, newName: Buffer.from('b'), newParent: 1n },
    });
    expect(b.case === 'entry' && b.value.attr!.ino).toBe(ino);
  });

  it('refuses names that leave the root', async () => {
    const client = new TestClient(server());
    await client.hello(['fs']);
    const { id } = await mount(client, undefined, true);
    for (const name of ['..', '.', 'a/b', '']) {
      const reply = await client.fs(id, {
        case: 'lookup',
        value: { name: Buffer.from(name), parent: 1n },
      });
      expect(reply.case === 'error' && reply.value.errno).toBe(Errno.EINVAL);
    }
  });

  it('answers operations that were not granted with ENOSYS', async () => {
    const client = new TestClient(server());
    await client.hello(['fs', 'fs.write']);
    const { id } = await mount(client);
    const reply = await client.fs(id, {
      case: 'symlink',
      value: { linkTarget: Buffer.from('x'), name: Buffer.from('l'), parent: 1n },
    });
    expect(reply.case === 'error' && reply.value.errno).toBe(Errno.ENOSYS);
  });

  it('pages a listing and continues a prefetch from what it did not reach', async () => {
    const { mkdir } = await import('node:fs/promises');
    for (const d of ['x', 'x/y', 'x/y/z']) await mkdir(path.join(root, d));
    for (let i = 0; i < 10; i += 1) await writeFile(path.join(root, `f${i}`), '');
    const client = new TestClient(server());
    await client.hello(['fs', 'fs.prefetch-tree']);
    const { id } = await mount(client, undefined, true);

    const page = await client.fs(id, {
      case: 'readdirplus',
      value: { ino: 1n, maxEntries: 4, offset: 0n },
    });
    expect(
      page.case === 'readdirplus' && page.value.entries.map((e) => Buffer.from(e.name).toString()),
    ).toEqual(['f0', 'f1', 'f2', 'f3']);
    expect(page.case === 'readdirplus' && page.value.eof).toBe(false);

    const tree = await client.fs(id, {
      case: 'prefetchTree',
      value: { ino: 1n, maxDepth: 5, maxDirs: 2, skipNames: [] },
    });
    expect(tree.case).toBe('prefetchTree');
    if (tree.case !== 'prefetchTree') return;
    expect(tree.value.dirs.length).toBe(2);
    expect(tree.value.unvisited.length).toBe(1);
  });

  it('resumes a mount with its inodes and handles after the session drops', async () => {
    await writeFile(path.join(root, 'a'), 'kept');
    const shared = server();
    const first = new TestClient(shared);
    await first.hello(['fs', 'fs.write', 'fs.resume']);
    const { id, mounted } = await mount(first);
    expect(mounted.resumeMs).toBe(5000);
    const entry = await first.fs(id, {
      case: 'lookup',
      value: { name: Buffer.from('a'), parent: 1n },
    });
    const ino = entry.case === 'entry' ? entry.value.attr!.ino : 0n;
    const opened = await first.fs(id, { case: 'open', value: { flags: 0, ino } });
    const fh = opened.case === 'opened' ? opened.value.fh : 0n;
    first.session.transportEnded();

    const second = new TestClient(shared);
    await second.hello(['fs', 'fs.write', 'fs.resume']);
    const resumed = await mount(second, mounted.resume);
    expect(resumed.mounted.resumed).toBe(true);
    expect(resumed.mounted.generation).toBe(mounted.generation);
    const data = await second.fs(resumed.id, {
      case: 'read',
      value: { fh, ino, offset: 0n, size: 10 },
    });
    expect(data.case === 'data' && Buffer.from(data.value.data).toString()).toBe('kept');

    const third = new TestClient(shared);
    await third.hello(['fs', 'fs.write', 'fs.resume']);
    const fresh = await mount(third, mounted.resume);
    expect(fresh.mounted.resumed).toBe(false);
    const stale = await third.fs(fresh.id, { case: 'getattr', value: { ino } });
    expect(stale.case === 'error' && stale.value.errno).toBe(Errno.ESTALE);
  });
});
