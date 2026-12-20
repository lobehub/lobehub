import path from 'node:path';

import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as TermClient from '../term/client';
import { registerTermCommand } from './term';

const { requestWithHost } = vi.hoisted(() => ({
  requestWithHost: vi.fn(async () => ({
    attached: 0,
    cols: 120,
    command: 'ls',
    createdAt: new Date().toISOString(),
    cursor: 0,
    cwd: '/x',
    name: 't1',
    pid: 1,
    rows: 32,
    status: 'running',
  })),
}));

vi.mock('../term/client', async (importOriginal) => ({
  ...(await importOriginal<typeof TermClient>()),
  requestWithHost,
}));

const run = (...args: string[]) => {
  const program = new Command();
  program.exitOverride();
  registerTermCommand(program);
  return program.parseAsync(['node', 'lh', 'term', ...args]);
};

describe('lh term new', () => {
  afterEach(() => vi.clearAllMocks());

  it('resolves a relative --cwd against the caller, not the host', async () => {
    // The host was started from another directory and would resolve it there.
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await run('new', '--cwd', 'project', '--json', '--', 'ls');

    expect(requestWithHost).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'ls', cwd: path.resolve('project'), op: 'new' }),
    );
  });
});
