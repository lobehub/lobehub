import { LocalSystemApiName } from '@lobechat/builtin-tool-local-system';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type ToolExecutionContext } from '../../types';

const mockExecuteToolCall = vi.fn(async () => ({ content: 'ok', success: true }));
vi.mock('@/server/services/deviceGateway/authorizedToolCall', () => ({
  executeAuthorizedDeviceToolCall: (_serverDB: unknown, ...args: unknown[]) =>
    (mockExecuteToolCall as any)(...args),
}));

const { localSystemRuntime } = await import('../localSystem');

const context = (overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext => ({
  activeDeviceId: 'device-1',
  operationId: 'op-1',
  toolCallId: 'call-1',
  toolManifestMap: {},
  userId: 'user-1',
  ...overrides,
});

const dispatchedParams = () => (mockExecuteToolCall.mock.calls[0] as unknown[])[0] as any;

describe('localSystemRuntime late-completion registration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lets the device report a command result later', async () => {
    const proxy = localSystemRuntime.factory(context()) as Record<string, (a: any) => any>;

    await proxy[LocalSystemApiName.runCommand]({ command: 'sleep 600' });

    expect(dispatchedParams().completion).toEqual({
      callbackUrl: expect.stringMatching(/\/api\/agent\/device-tool-completion$/),
      toolCallId: 'call-1',
      // Outlives the server's own deadline, so the server — not the gateway —
      // decides when the wait is over.
      ttlMs: expect.any(Number),
    });
    expect(dispatchedParams().completion.ttlMs).toBeGreaterThan(30 * 60 * 1000);
  });

  it('registers nothing for a call that cannot outlive itself', async () => {
    const proxy = localSystemRuntime.factory(context()) as Record<string, (a: any) => any>;

    await proxy[LocalSystemApiName.readFile]({ path: 'a.txt' });

    expect(dispatchedParams().completion).toBeUndefined();
  });

  it('registers nothing for a background start, which is answered with its handle', async () => {
    const proxy = localSystemRuntime.factory(context()) as Record<string, (a: any) => any>;

    await proxy[LocalSystemApiName.runCommand]({ command: 'pnpm dev', run_in_background: true });

    expect(dispatchedParams().completion).toBeUndefined();
  });

  it('registers nothing without a tool call id to correlate', async () => {
    const proxy = localSystemRuntime.factory(context({ toolCallId: undefined })) as Record<
      string,
      (a: any) => any
    >;

    await proxy[LocalSystemApiName.runCommand]({ command: 'sleep 600' });

    expect(dispatchedParams().completion).toBeUndefined();
  });
});

describe('localSystemRuntime device time', () => {
  it.each([true, false])(
    "passes on the device's own execution time (success: %s)",
    async (success) => {
      mockExecuteToolCall.mockResolvedValueOnce({
        content: 'done',
        deviceExecutionTime: 42,
        success,
      } as any);
      const proxy = localSystemRuntime.factory(context()) as Record<string, (a: any) => any>;

      const result = await proxy[LocalSystemApiName.writeFile]({ content: 'a', path: 'a.txt' });

      expect(result.deviceExecutionTime).toBe(42);
    },
  );
});

describe('localSystemRuntime background task snapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('records a command still running on the device as a device task', async () => {
    mockExecuteToolCall.mockResolvedValueOnce({
      content: 'started',
      state: { commandId: 'sh-1', isBackground: true, success: true },
      success: true,
    } as any);
    const proxy = localSystemRuntime.factory(context()) as Record<string, (a: any) => any>;

    const result = await proxy[LocalSystemApiName.runCommand]({
      command: 'pnpm dev',
      description: 'Start the dev server',
      run_in_background: true,
    });

    expect(result.state.backgroundTask).toMatchObject({
      description: 'Start the dev server',
      host: { deviceId: 'device-1', kind: 'device' },
      status: 'running',
      taskId: 'sh-1',
    });
  });

  it('records nothing for a command that finished on the device', async () => {
    mockExecuteToolCall.mockResolvedValueOnce({
      content: 'ok',
      state: { commandId: 'sh-1', exitCode: 0, isBackground: false, success: true },
      success: true,
    } as any);
    const proxy = localSystemRuntime.factory(context()) as Record<string, (a: any) => any>;

    const result = await proxy[LocalSystemApiName.runCommand]({ command: 'echo ok' });

    expect(result.state.backgroundTask).toBeUndefined();
  });
});
