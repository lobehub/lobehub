// @vitest-environment node
import { executeToolWithRetry } from '@lobechat/agent-runtime';
import { ToolDispatchRefusedError } from '@lobechat/mecha';
import { describe, expect, it, vi } from 'vitest';

import { assertCurrentToolDispatch } from '@/server/services/contextReplay/toolDispatch';

import { ToolExecutionService } from './index';

const refusal =
  'Execution device changed after this run started: this conversation was moved from device a to device b';

vi.mock('@/server/services/contextReplay/toolDispatch', () => ({
  assertCurrentToolDispatch: vi.fn(async () => {
    throw new ToolDispatchRefusedError('device_changed', refusal, {
      boundNow: 'b',
      routedTo: 'a',
      startedOn: 'a',
    });
  }),
}));

describe('ToolExecutionService dispatch refusal', () => {
  it('tells the model why a call was refused instead of failing the step', async () => {
    const execute = vi.fn();
    const service = new ToolExecutionService({
      builtinToolsExecutor: { execute } as any,
      mcpService: {} as any,
    });

    const { attempts, result } = await executeToolWithRetry(
      () =>
        service.executeTool(
          {
            apiName: 'runCommand',
            arguments: '{"command":"echo ok"}',
            id: 'call_refused',
            identifier: 'lobe-local-system',
            type: 'builtin',
          },
          {
            activeDeviceId: 'a',
            agentId: 'agt_a',
            executionBinding: {
              agentDeviceId: null,
              executionTarget: 'device',
              topicDeviceId: 'a',
            },
            serverDB: {} as any,
            toolManifestMap: {},
            topicId: 'tpc_a',
            userId: 'user_a',
          },
        ),
      { maxRetries: 2 },
    );

    expect(execute).not.toHaveBeenCalled();
    expect(attempts).toBe(1);
    expect(result.success).toBe(false);
    expect(result.content).toContain(refusal);
    expect(result.error).toMatchObject({
      body: { detail: { boundNow: 'b', routedTo: 'a', startedOn: 'a' }, reason: 'device_changed' },
      code: 'TOOL_DISPATCH_REFUSED',
      message: refusal,
    });
    // The run's start-of-run binding is what the call is judged against.
    expect(vi.mocked(assertCurrentToolDispatch)).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedBinding: { agentDeviceId: null, executionTarget: 'device', topicDeviceId: 'a' },
        expectedDeviceId: 'a',
      }),
    );
  });
});
