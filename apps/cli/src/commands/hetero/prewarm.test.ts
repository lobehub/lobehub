import path from 'node:path';
import type * as Readline from 'node:readline';
import { PassThrough } from 'node:stream';

import { HETERO_PREWARM_CLAIM_READY_LINE } from '@lobechat/heterogeneous-agents/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { keepHostLhFirst, waitForPrewarmClaim } from './prewarm';

const mocks = vi.hoisted(() => ({
  spawnAgent: vi.fn(),
  stdin: undefined as unknown as PassThrough,
}));

vi.mock('node:readline', async (importOriginal) => {
  const actual = await importOriginal<typeof Readline>();
  const createInterface: typeof actual.createInterface = (options: any) =>
    actual.createInterface({ ...options, input: mocks.stdin });
  return { ...actual, createInterface, default: { ...actual, createInterface } };
});
vi.mock('@lobechat/heterogeneous-agents/builtinMcp', () => ({
  LobeBuiltinMcpServer: class {
    registerOperation = () => ({});
    start = async () => {};
    stop = async () => {};
    urlForOperation = () => 'http://127.0.0.1/mcp';
  },
}));
vi.mock('@lobechat/heterogeneous-agents/askUser', () => ({ AskUserBridge: class {} }));
vi.mock('@lobechat/heterogeneous-agents/spawn', () => ({
  createPrewarmRunContext: async () => ({ bind: async () => {}, cleanup: async () => {}, env: {} }),
  spawnAgent: mocks.spawnAgent,
}));
vi.mock('./spawnOptions', () => ({
  buildHeteroSpawnOptions: async () => ({ resolvedCommand: {}, spawnOptions: {} }),
}));
vi.mock('./lambdaImageUploader', () => ({ createLambdaImageUploader: () => undefined }));

describe('keepHostLhFirst', () => {
  it('puts the dir the host put first ahead of a login-shell PATH', () => {
    const env = { PATH: ['/opt/homebrew/bin', '/tmp/lh-shim', '/usr/bin'].join(path.delimiter) };
    keepHostLhFirst(env, ['/tmp/lh-shim', '/usr/bin'].join(path.delimiter));
    expect(env.PATH.split(path.delimiter)).toEqual([
      '/tmp/lh-shim',
      '/opt/homebrew/bin',
      '/usr/bin',
    ]);
  });

  it('leaves an env that inherits PATH alone', () => {
    const env: Record<string, string> = {};
    keepHostLhFirst(env, '/tmp/lh-shim');
    expect(env).toEqual({});
  });
});

describe('waitForPrewarmClaim', () => {
  let exit: ReturnType<typeof vi.spyOn>;
  let stdout: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mocks.stdin = new PassThrough();
    mocks.spawnAgent.mockReset();
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    exit.mockRestore();
    stdout.mockRestore();
  });

  it('never acknowledges a claim that arrives once Claude Code exited', async () => {
    let agentExited!: (handle: unknown) => void;
    mocks.spawnAgent.mockReturnValue(new Promise((resolve) => (agentExited = resolve)));

    void waitForPrewarmClaim({ type: 'claude-code' });
    mocks.stdin.write(`${JSON.stringify({ type: 'init' })}\n`);
    await vi.waitFor(() => expect(mocks.spawnAgent).toHaveBeenCalled());

    // Claude Code exits by itself; the dispatcher claims before the wrapper is gone.
    agentExited({ kill: vi.fn() });
    await Promise.resolve();
    mocks.stdin.write(
      `${JSON.stringify({
        identity: { jwt: 'j', operationId: 'op', serverUrl: 'https://s', topicId: 't' },
        input: 'hi',
        type: 'claim',
      })}\n`,
    );

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    const written = stdout.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(written).not.toContain(HETERO_PREWARM_CLAIM_READY_LINE);
  });
});
