// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { serveLocalSystem } from './localSystem';
import { splitLibraries } from './runtime';

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), 'eval-local-system-'));
});
afterEach(() => rmSync(cwd, { force: true, recursive: true }));

const open = async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  serveLocalSystem(input, output);
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  expect(await next()).toEqual({ ready: true });
  return async (route: string, body: unknown = {}) => {
    input.write(`${JSON.stringify({ body, id: 7, path: route })}\n`);
    return next();
  };
};

const tool = (apiName: string, args: object) => ({ apiName, arguments: JSON.stringify(args) });

describe('local-system', () => {
  it('writes files and runs commands where it was started', async () => {
    const ask = await open();
    const file = path.join(cwd, 'note.txt');

    const written = await ask('/tool-call', tool('writeFile', { content: 'hello', path: file }));
    expect(written).toMatchObject({ body: { success: true }, id: 7, status: 200 });
    expect(readFileSync(file, 'utf8')).toBe('hello');

    const { body } = await ask('/tool-call', tool('runCommand', { command: 'cat note.txt', cwd }));
    expect(body).toMatchObject({ success: true });
    expect(body.content).toContain('hello');
  });

  it('moves files', async () => {
    const ask = await open();
    const [oldPath, newPath] = ['a.txt', 'b.txt'].map((name) => path.join(cwd, name));
    await ask('/tool-call', tool('writeFile', { content: 'hello', path: oldPath }));

    const { body } = await ask('/tool-call', tool('moveFiles', { items: [{ newPath, oldPath }] }));
    expect(body).toMatchObject({ state: { successCount: 1 }, success: true });
    expect(readFileSync(newPath, 'utf8')).toBe('hello');
  });

  it('says where it works', async () => {
    const ask = await open();
    const { body } = await ask('/system-info');
    expect(body.systemInfo.workingDirectory).toBe(process.cwd());
  });

  it('answers a request it cannot serve instead of leaving it open', async () => {
    const ask = await open();
    expect((await ask('/tool-call', tool('noSuchTool', {}))).body).toMatchObject({
      error: 'Unknown tool API: noSuchTool',
      success: false,
    });
    expect((await ask('/rpc', { method: 'noSuchMethod' })).body.success).toBe(false);
  });

  it('round-trips files containing U+2028 and U+2029 without breaking JSONL framing', async () => {
    const ask = await open();
    const file = path.join(cwd, 'unicode-sep.md');
    const content = 'JSON schema:\u2028\u2028{"ok":true}\u2029tail';

    const written = await ask('/tool-call', tool('writeFile', { content, path: file }));
    expect(written).toMatchObject({ body: { success: true }, id: 7, status: 200 });
    expect(readFileSync(file, 'utf8')).toBe(content);

    const read = await ask('/tool-call', tool('readFile', { path: file }));
    expect(read.body).toMatchObject({ success: true });
    expect(read.body.content).toContain(content);
  });
});

describe('splitLibraries', () => {
  it('finds the loader of either architecture', () => {
    for (const loader of ['/lib/ld-linux-aarch64.so.1', '/lib64/ld-linux-x86-64.so.2']) {
      expect(splitLibraries(['linux-vdso.so.1', '/lib/libc.so.6', loader])).toEqual({
        libraries: ['/lib/libc.so.6'],
        loader,
      });
    }
  });
});
