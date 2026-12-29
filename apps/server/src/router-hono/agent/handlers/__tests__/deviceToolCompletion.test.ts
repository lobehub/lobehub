// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { deviceToolCompletion } from '../deviceToolCompletion';

const mockCompleteDeferredShell = vi.fn(async () => ({ handled: true, resumed: true }) as any);
const mockResolveOwner = vi.fn(async () => ({ userId: 'user_1' }) as any);

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => ({}) as any,
}));

vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    completeDeferredShell = mockCompleteDeferredShell;
  },
}));

const mockCompleteShell = vi.fn(async (..._args: unknown[]) => ({ handled: true, resumed: true }));
vi.mock('@/server/services/goAgentRuntime/turn/deviceResult', () => ({
  completeShell: (...args: unknown[]) => mockCompleteShell(...args),
}));
vi.mock('@/server/services/goAgentRuntime/turn/services', () => ({
  turnServices: () => 'services',
}));

vi.mock('../resolveOperationOwner', () => ({
  resolveOperationOwner: () => mockResolveOwner(),
}));

function buildContext(body: unknown) {
  return {
    json: (b: any, status = 200) => Response.json(b, { status }),
    req: { json: async () => body },
  } as any;
}

const completion = {
  deviceId: 'device_1',
  operationId: 'op_1',
  result: {
    content: 'Command completed successfully.',
    state: { exitCode: 0, running: false },
    success: true,
  },
  toolCallId: 'call_1',
  userId: 'user_1',
};

describe('deviceToolCompletion', () => {
  useGoDeployment();
  let infoSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('resumes the parked operation with the device result', async () => {
    const res = await deviceToolCompletion(buildContext(completion));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ handled: true, resumed: true });
    expect(mockCompleteDeferredShell).toHaveBeenCalledWith({
      operationId: 'op_1',
      result: expect.objectContaining({
        content: 'Command completed successfully.',
        state: { exitCode: 0, running: false },
        success: true,
        toolCallId: 'call_1',
      }),
    });
  });

  it.each([undefined, 'legacy', 'go-v1'])(
    'hands a command of a Go turn to that turn, whoever dispatched it (%s)',
    async (engine) => {
      const body = {
        ...completion,
        engine,
        operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      };
      expect((await deviceToolCompletion(buildContext(body))).status).toBe(200);
      expect(mockCompleteShell).toHaveBeenCalledExactlyOnceWith(
        'services',
        'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
        expect.objectContaining({ success: true, toolCallId: 'call_1' }),
      );
      expect(mockCompleteDeferredShell).not.toHaveBeenCalled();
      const other = await deviceToolCompletion(buildContext({ ...body, userId: 'user_2' }));
      expect(other.status).toBe(403);
      expect(mockCompleteShell).toHaveBeenCalledOnce();
    },
  );

  it('has the device stop sending what a Go turn waited for once the engine is gone', async () => {
    vi.stubEnv('AGENT_RUNTIME_WORKER_URL', '');
    const body = { ...completion, operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef' };

    // 4xx → the gateway answers `rejected`; a 5xx would have it sent for ever.
    expect((await deviceToolCompletion(buildContext(body))).status).toBe(404);
    expect(mockCompleteShell).not.toHaveBeenCalled();
    expect(mockCompleteDeferredShell).not.toHaveBeenCalled();
    expect((await deviceToolCompletion(buildContext(completion))).status).toBe(200);
  });

  it('normalizes a device error string into a tool error', async () => {
    await deviceToolCompletion(
      buildContext({
        ...completion,
        result: { content: 'shell_id not found', error: 'NOT_FOUND', success: false },
      }),
    );

    expect(mockCompleteDeferredShell).toHaveBeenCalledWith(
      expect.objectContaining({
        result: expect.objectContaining({
          error: { message: 'NOT_FOUND', type: 'device_error' },
          success: false,
        }),
      }),
    );
  });

  it('refuses a completion from another account', async () => {
    const res = await deviceToolCompletion(buildContext({ ...completion, userId: 'user_2' }));

    // 4xx → the gateway answers `rejected` and the device stops resending.
    expect(res.status).toBe(403);
    expect(mockCompleteDeferredShell).not.toHaveBeenCalled();
  });

  it('matches a workspace device against the run workspace', async () => {
    mockResolveOwner.mockResolvedValueOnce({ userId: 'user_9', workspaceId: 'ws_1' });

    const res = await deviceToolCompletion(
      buildContext({ ...completion, userId: undefined, workspaceId: 'ws_1' }),
    );

    expect(res.status).toBe(200);
    expect(mockCompleteDeferredShell).toHaveBeenCalled();
  });

  it('refuses a workspace device for a run in another workspace', async () => {
    mockResolveOwner.mockResolvedValueOnce({ userId: 'user_1', workspaceId: 'ws_other' });

    const res = await deviceToolCompletion(
      buildContext({ ...completion, userId: undefined, workspaceId: 'ws_1' }),
    );

    expect(res.status).toBe(403);
    expect(mockCompleteDeferredShell).not.toHaveBeenCalled();
  });

  it('asks for a resend while the placeholder is not written yet', async () => {
    mockCompleteDeferredShell.mockResolvedValueOnce({
      handled: false,
      reason: 'placeholder_missing',
    });

    const res = await deviceToolCompletion(buildContext(completion));

    // 5xx → the gateway answers `retry`; acknowledging would drop the only copy.
    expect(res.status).toBe(503);
  });

  it('rejects a completion whose tool message is gone so the device stops resending', async () => {
    mockCompleteDeferredShell.mockResolvedValueOnce({
      handled: false,
      reason: 'placeholder_gone',
    });

    const res = await deviceToolCompletion(buildContext(completion));

    // 4xx → the gateway answers `rejected`; a 5xx kept the device retrying a
    // write that can never land.
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ reason: 'placeholder_gone' });
  });

  it.each(['operation_gone', 'operation_ended', 'no_step_in_flight'])(
    'rejects a completion nothing is waiting for any more (%s)',
    async (wait) => {
      mockCompleteDeferredShell.mockResolvedValueOnce({
        handled: false,
        reason: 'not_awaiting',
        wait,
      });

      const res = await deviceToolCompletion(buildContext(completion));

      // 4xx → the gateway answers `rejected`: the run ended, was interrupted, or
      // has no step left that could park this call, so a resend can never land.
      expect(res.status).toBe(404);
      await expect(res.json()).resolves.toMatchObject({ reason: 'not_awaiting', wait });
    },
  );

  it('logs which call a 503 or 404 was for, without the result', async () => {
    mockCompleteDeferredShell
      .mockResolvedValueOnce({ handled: false, reason: 'placeholder_missing' })
      .mockResolvedValueOnce({ handled: false, reason: 'not_awaiting', wait: 'operation_ended' })
      .mockResolvedValueOnce({ handled: false, reason: 'placeholder_gone' });

    await deviceToolCompletion(buildContext(completion));
    await deviceToolCompletion(buildContext(completion));
    await deviceToolCompletion(buildContext(completion));

    const lines = infoSpy.mock.calls.map(([line]: unknown[]) => String(line));
    expect(lines).toEqual([
      expect.stringContaining(
        'status=503, operationId=op_1, toolCallId=call_1, reason=placeholder_missing',
      ),
      expect.stringContaining(
        'status=404, operationId=op_1, toolCallId=call_1, reason=not_awaiting:operation_ended',
      ),
      expect.stringContaining(
        'status=404, operationId=op_1, toolCallId=call_1, reason=placeholder_gone',
      ),
    ]);
    for (const line of lines) expect(line).not.toContain('Command completed successfully.');
  });

  it('acknowledges a completion for a call that was never parked', async () => {
    mockCompleteDeferredShell.mockResolvedValueOnce({
      handled: false,
      reason: 'not_deferred_shell',
    });

    const res = await deviceToolCompletion(buildContext(completion));

    expect(res.status).toBe(200);
  });

  it('answers 404 for an unknown operation', async () => {
    mockResolveOwner.mockResolvedValueOnce(undefined);

    const res = await deviceToolCompletion(buildContext(completion));

    expect(res.status).toBe(404);
  });

  it('rejects a malformed body', async () => {
    const res = await deviceToolCompletion(buildContext({ operationId: 'op_1' }));

    expect(res.status).toBe(400);
  });

  it('lets the device retry when delivery throws', async () => {
    mockCompleteDeferredShell.mockRejectedValueOnce(new Error('db down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await deviceToolCompletion(buildContext(completion));

    expect(res.status).toBe(500);
  });
});
