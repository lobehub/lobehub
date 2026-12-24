import type { LocalHeterogeneousAgentType } from '@lobechat/heterogeneous-agents';
import { HETEROGENEOUS_AGENT_CONFIGS } from '@lobechat/heterogeneous-agents';
import { HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV } from '@lobechat/heterogeneous-agents/protocol';
import type * as HeteroSpawn from '@lobechat/heterogeneous-agents/spawn';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerHeteroCommand } from './index';

const { mockResolveHeteroSpawnCommand, mockSpawnAgent } = vi.hoisted(() => ({
  mockResolveHeteroSpawnCommand: vi.fn(),
  mockSpawnAgent: vi.fn(),
}));

vi.mock('@lobechat/heterogeneous-agents/spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof HeteroSpawn>()),
  spawnAgent: mockSpawnAgent,
}));
vi.mock('@lobechat/heterogeneous-agents/resolveCliCommand', () => ({
  resolveHeteroSpawnCommand: mockResolveHeteroSpawnCommand,
}));
vi.mock('../../api/client', () => ({ getTrpcClient: vi.fn() }));

describe('hetero exec start-up cancellation', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubEnv(HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV, '');
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`__exit__${code}`);
    }) as any);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    mockResolveHeteroSpawnCommand.mockImplementation(
      async (agentType: LocalHeterogeneousAgentType, command?: string) => ({
        command:
          command ??
          HETEROGENEOUS_AGENT_CONFIGS.find(({ type }) => type === agentType)!.defaultCommand,
      }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    mockSpawnAgent.mockReset();
  });

  it('aborts the spawn when a cancel arrives while images are still downloading', async () => {
    const signalHandlers = new Map<string, () => void>();
    vi.spyOn(process, 'on').mockImplementation(((event: string, listener: () => void) => {
      if (event === 'SIGINT' || event === 'SIGTERM') signalHandlers.set(event, listener);
      return process;
    }) as typeof process.on);
    vi.spyOn(process, 'off').mockImplementation(((event: string) => {
      signalHandlers.delete(event);
      return process;
    }) as typeof process.off);

    let startupSignal: AbortSignal | undefined;
    mockSpawnAgent.mockImplementation(
      (opts: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          startupSignal = opts.signal;
          opts.signal?.addEventListener('abort', () => reject(opts.signal!.reason));
        }),
    );

    const program = new Command();
    program.exitOverride();
    registerHeteroCommand(program);
    const command = program
      .parseAsync(['hetero', 'exec', '--type', 'claude-code', '--prompt', 'hi'], { from: 'user' })
      .catch((error) => {
        if (!(error instanceof Error && error.message.startsWith('__exit__'))) throw error;
      });
    for (let index = 0; index < 50 && !startupSignal; index += 1) await Promise.resolve();
    expect(startupSignal?.aborted).toBe(false);

    signalHandlers.get('SIGTERM')?.();
    await command;

    expect(startupSignal?.aborted).toBe(true);
    expect(exitSpy).toHaveBeenCalledWith(143);
  });
});
