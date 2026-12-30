import { describe, expect, it, vi } from 'vitest';

import { CloudSandboxExecutionRuntime } from './index';

const runtimeReturning = (result: Record<string, unknown>) =>
  new CloudSandboxExecutionRuntime({
    callTool: vi.fn(async () => ({ result, success: true })),
    exportAndUploadFile: vi.fn(),
  } as any);

describe('CloudSandboxExecutionRuntime background commands', () => {
  it('records a background command as a sandbox task', async () => {
    const runtime = runtimeReturning({ commandId: 'cmd-1', success: true });

    const output = await runtime.runCommand({
      background: true,
      command: 'pnpm dev',
      description: 'Start the dev server',
    });

    expect(output.state.backgroundTask).toMatchObject({
      description: 'Start the dev server',
      host: { kind: 'sandbox' },
      status: 'running',
      taskId: 'cmd-1',
    });
  });

  it('records nothing for a command that finished', async () => {
    const runtime = runtimeReturning({ exitCode: 0, output: 'ok', success: true });

    const output = await runtime.runCommand({ command: 'echo ok' });

    expect(output.state.backgroundTask).toBeUndefined();
  });
});
