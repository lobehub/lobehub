import { afterEach, describe, expect, it, vi } from 'vitest';

import { completeDeferredShell } from '../asyncShellResult';

const POLL_PLUGIN = {
  id: 'msg_placeholder',
  state: {
    asyncShell: { commandId: 'sh-1', startedAt: '2026-01-01T00:00:00.000Z', timeoutMs: 1_800_000 },
    status: 'pending',
  },
  toolCallId: 'call_1',
};

const buildDeps = (
  plugin: unknown = POLL_PLUGIN,
  backfillSuccess = true,
  backfillNotFound = false,
) => {
  const updateToolMessage = vi.fn(async (_id: string, _payload: any) => ({
    ...(backfillNotFound && { notFound: true }),
    success: backfillSuccess,
  }));
  const tryResumeParentFromAsyncTool = vi.fn(async () => true);
  // Passthrough by default: no `afterToolCall` policy configured.
  const controlCompletedToolResult = vi.fn(async (input: any) => ({
    blocked: false,
    cancelled: false,
    result: input.result,
  }));

  const findMessagePluginByToolCallId = vi.fn(
    async (_toolCallId: string, _options?: any) => plugin,
  );
  const findMessagePlugin = vi.fn(async (_id: string): Promise<any> => undefined);
  // Not paused yet by default: the lookup falls back to the call id.
  const findParkedToolMessageId = vi.fn(
    async (_operationId: string, _toolCallId: string): Promise<string | undefined> => undefined,
  );

  return {
    deps: {
      controlCompletedToolResult,
      findParkedToolMessageId,
      messageModel: { findMessagePlugin, findMessagePluginByToolCallId, updateToolMessage } as any,
      tryResumeParentFromAsyncTool,
    },
    controlCompletedToolResult,
    findMessagePlugin,
    findMessagePluginByToolCallId,
    findParkedToolMessageId,
    tryResumeParentFromAsyncTool,
    updateToolMessage,
  };
};

describe('completeDeferredShell', () => {
  it("writes into the row the operation's paused state names", async () => {
    // Two parked shells in one scope can share a provider `tool_call_id`; the
    // paused state names this operation's own placeholder, so recency or the
    // call id never picks the other one.
    const {
      deps,
      findMessagePlugin,
      findMessagePluginByToolCallId,
      findParkedToolMessageId,
      tryResumeParentFromAsyncTool,
      updateToolMessage,
    } = buildDeps();
    findParkedToolMessageId.mockResolvedValueOnce('msg_parked_own');
    findMessagePlugin.mockResolvedValueOnce({ ...POLL_PLUGIN, id: 'msg_parked_own' });

    const outcome = await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: { content: 'ok', success: true, toolCallId: 'call_1' },
    });

    expect(findParkedToolMessageId).toHaveBeenCalledWith('op_1', 'call_1');
    expect(findMessagePlugin).toHaveBeenCalledWith('msg_parked_own');
    expect(findMessagePluginByToolCallId).not.toHaveBeenCalled();
    expect(updateToolMessage).toHaveBeenCalledWith('msg_parked_own', expect.anything());
    expect(tryResumeParentFromAsyncTool).toHaveBeenCalledWith(
      { parentOperationId: 'op_1' },
      expect.objectContaining({ knownFulfilledMessageId: 'msg_parked_own' }),
    );
    expect(outcome).toEqual({ handled: true, resumed: true });
  });

  it('reports the placeholder gone when the row the paused state names was deleted', async () => {
    const { deps, findMessagePluginByToolCallId, findParkedToolMessageId, updateToolMessage } =
      buildDeps();
    findParkedToolMessageId.mockResolvedValueOnce('msg_deleted');

    const outcome = await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: { content: 'ok', success: true, toolCallId: 'call_1' },
    });

    // The park wrote that row before pausing, so this is a deletion, not the
    // not-yet-written race: no resend can land.
    expect(outcome).toEqual({ handled: false, reason: 'placeholder_gone' });
    expect(findMessagePluginByToolCallId).not.toHaveBeenCalled();
    expect(updateToolMessage).not.toHaveBeenCalled();
  });

  it('before the pause persists, only accepts a row this operation parked', async () => {
    // `tool_call_id` can repeat even within one scope: another live parked
    // shell's placeholder must never take this answer, so the fallback is
    // narrowed to rows that record this operation.
    const { deps, findMessagePluginByToolCallId } = buildDeps();

    await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: { content: 'ok', success: true, toolCallId: 'call_1' },
    });

    expect(findMessagePluginByToolCallId).toHaveBeenCalledWith('call_1', {
      stateContains: { asyncShell: { operationId: 'op_1' } },
    });
  });

  describe('execution time', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const parkedAt = (waitedMs?: number) => ({
      ...POLL_PLUGIN,
      state: {
        ...POLL_PLUGIN.state,
        asyncShell: { ...POLL_PLUGIN.state.asyncShell, waitedMs },
      },
    });

    it('records the whole wait: the parking step plus the time parked', async () => {
      vi.useFakeTimers({ now: new Date('2026-01-01T00:00:07.000Z') });
      const { deps, updateToolMessage } = buildDeps(parkedAt(55_000));

      await completeDeferredShell(deps, {
        operationId: 'op_1',
        result: { content: 'ok', executionTimeMs: 61_500, success: true, toolCallId: 'call_1' },
      });

      expect(updateToolMessage.mock.calls[0][1].metadata).toEqual({
        toolExecutionTimeMs: 62_000,
        toolResultStop: false,
        toolResultSuccess: true,
      });
    });

    it("falls back to the device's figure for a row parked without the wait", async () => {
      vi.useFakeTimers({ now: new Date('2026-01-01T00:00:07.000Z') });
      const { deps, updateToolMessage } = buildDeps(parkedAt());

      await completeDeferredShell(deps, {
        operationId: 'op_1',
        result: { content: 'ok', executionTimeMs: 61_500, success: true, toolCallId: 'call_1' },
      });

      expect(updateToolMessage.mock.calls[0][1].metadata.toolExecutionTimeMs).toBe(61_500);
    });

    it('records a command that outlived its deadline as failed, with its wait', async () => {
      vi.useFakeTimers({ now: new Date('2026-01-01T00:30:00.000Z') });
      const { deps, updateToolMessage } = buildDeps(parkedAt(55_000));

      await completeDeferredShell(deps, {
        operationId: 'op_1',
        reason: 'timeout',
        result: { content: null, success: false, toolCallId: 'call_1' },
      });

      expect(updateToolMessage.mock.calls[0][1].metadata).toMatchObject({
        toolExecutionTimeMs: 1_855_000,
        toolResultSuccess: false,
      });
    });
  });

  it('backfills the placeholder and resumes the parked operation', async () => {
    const { deps, tryResumeParentFromAsyncTool, updateToolMessage } = buildDeps();

    const outcome = await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: {
        content: 'Command completed successfully.\nstdout: 42 tests passed',
        state: { exitCode: 0 },
        success: true,
        toolCallId: 'call_1',
      },
    });

    expect(outcome).toEqual({ handled: true, resumed: true });
    expect(updateToolMessage).toHaveBeenCalledWith(
      'msg_placeholder',
      expect.objectContaining({
        content: 'Command completed successfully.\nstdout: 42 tests passed',
        // Idempotent: a duplicate late result (or the expiry message racing it)
        // must not overwrite the answer that landed first.
        onlyIfEmpty: true,
        pluginState: expect.objectContaining({ exitCode: 0, status: 'completed' }),
      }),
    );
    // The barrier trusts this write instead of re-reading a lagging replica.
    expect(tryResumeParentFromAsyncTool).toHaveBeenCalledWith(
      { parentOperationId: 'op_1' },
      expect.objectContaining({
        knownFulfilledMessageId: 'msg_placeholder',
        scheduleVerifyOnHold: true,
      }),
    );
  });

  it('keeps the device command state the tool card renders', async () => {
    const { deps, updateToolMessage } = buildDeps();

    // A device reports the late result in `getCommandOutput`'s shape: output
    // and liveness, but no command id of its own.
    await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: {
        content: 'Exit code: 0\n42 tests passed',
        state: { exitCode: 0, running: false, status: 'done', stdout: '42 tests passed' },
        success: true,
        toolCallId: 'call_1',
      },
    });

    expect(updateToolMessage).toHaveBeenCalledWith(
      'msg_placeholder',
      expect.objectContaining({
        pluginState: expect.objectContaining({
          asyncShell: expect.objectContaining({ commandId: 'sh-1' }),
          commandId: 'sh-1',
          exitCode: 0,
          running: false,
          // The park's outcome wins over a same-named device field.
          status: 'completed',
          stdout: '42 tests passed',
        }),
      }),
    );
  });

  it('size-limits the answer the way the synchronous path does', async () => {
    const archive = {
      agentId: 'agent_1',
      canReadArchive: true,
      maxLength: 100,
      topicId: 'topic_1',
    };
    const { deps, updateToolMessage } = buildDeps({
      ...POLL_PLUGIN,
      state: { ...POLL_PLUGIN.state, asyncShell: { ...POLL_PLUGIN.state.asyncShell, archive } },
    });
    const archiveResult = vi.fn(async () => 'first 100 chars… [archived]');
    const noisy = 'x'.repeat(10_000);

    await completeDeferredShell(
      { ...deps, archiveResult },
      {
        operationId: 'op_1',
        result: { content: noisy, state: { exitCode: 0 }, success: true, toolCallId: 'call_1' },
      },
    );

    // The parked step recorded its limit; a noisy background command must not
    // bypass it just because its answer arrived late.
    expect(archiveResult).toHaveBeenCalledWith(
      expect.objectContaining({ ...archive, content: noisy, toolCallId: 'call_1' }),
    );
    expect(updateToolMessage).toHaveBeenCalledWith(
      'msg_placeholder',
      expect.objectContaining({ content: 'first 100 chars… [archived]' }),
    );
  });

  it('does not archive a result the policy withheld', async () => {
    const { deps, controlCompletedToolResult } = buildDeps({
      ...POLL_PLUGIN,
      state: {
        ...POLL_PLUGIN.state,
        asyncShell: { ...POLL_PLUGIN.state.asyncShell, archive: { canReadArchive: true } },
      },
    });
    controlCompletedToolResult.mockResolvedValueOnce({
      blocked: true,
      cancelled: false,
      result: { content: 'Denied by policy.', success: false },
    });
    const archiveResult = vi.fn(async (input: { content: string }) => input.content);

    await completeDeferredShell(
      { ...deps, archiveResult },
      {
        operationId: 'op_1',
        result: { content: 'secret output', success: true, toolCallId: 'call_1' },
      },
    );

    expect(archiveResult).not.toHaveBeenCalled();
  });

  it('runs the result policy before the answer reaches history', async () => {
    const { deps, controlCompletedToolResult, updateToolMessage } = buildDeps();
    // A configured `afterToolCall` policy denies the command's output. This
    // completion never travelled through `ServerToolTransport`, so the gate has
    // to run here as well — otherwise the raw device text is what history and
    // the model get.
    controlCompletedToolResult.mockResolvedValueOnce({
      blocked: true,
      cancelled: false,
      result: {
        content: 'Denied by policy.',
        error: 'hook_denied',
        state: { phase: 'afterToolCall', type: 'blocked' },
        success: false,
      },
    } as any);

    await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: { content: 'secret', state: { exitCode: 0 }, success: true, toolCallId: 'call_1' },
    });

    expect(controlCompletedToolResult).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op_1', toolMessageId: 'msg_placeholder' }),
    );
    expect(updateToolMessage).toHaveBeenCalledWith(
      'msg_placeholder',
      expect.objectContaining({
        content: 'Denied by policy.',
        pluginError: 'hook_denied',
        // A withheld result replaces the whole state, including the shell ids.
        replacePluginState: true,
      }),
    );
  });

  it('marks a failed command and still resumes', async () => {
    const { deps, tryResumeParentFromAsyncTool, updateToolMessage } = buildDeps();

    await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: { content: null, state: { exitCode: 2 }, success: true, toolCallId: 'call_1' },
    });

    expect(updateToolMessage).toHaveBeenCalledWith(
      'msg_placeholder',
      expect.objectContaining({
        content: 'Command failed with exit code 2.',
        pluginState: expect.objectContaining({ status: 'error' }),
      }),
    );
    expect(tryResumeParentFromAsyncTool).toHaveBeenCalled();
  });

  it('reports a timeout without claiming the command failed', async () => {
    const { deps, updateToolMessage } = buildDeps();

    await completeDeferredShell(deps, {
      operationId: 'op_1',
      reason: 'timeout',
      result: { content: null, success: false, toolCallId: 'call_1' },
    });

    const [, payload] = updateToolMessage.mock.calls[0] as unknown as [string, any];
    // The command may still be running on the device: say so and name the shell
    // so the model can check on it instead of re-running the work.
    expect(payload.content).toContain('may still be running');
    expect(payload.content).toContain('sh-1');
    expect(payload.pluginError).toMatchObject({ type: 'timeout' });
    expect(payload.pluginState).toMatchObject({ status: 'error' });
  });

  it('keeps looking for a placeholder the park has not written yet', async () => {
    const { deps, tryResumeParentFromAsyncTool, updateToolMessage } = buildDeps();
    // A command that ends immediately can report before `parkAsyncShell` has
    // inserted the row: miss once, then find it.
    deps.messageModel.findMessagePluginByToolCallId = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue(POLL_PLUGIN);

    const outcome = await completeDeferredShell(
      { ...deps, placeholderWait: { attempts: 3, intervalMs: 0 } },
      {
        operationId: 'op_1',
        result: { content: 'fast', success: true, toolCallId: 'call_1' },
      },
    );

    expect(outcome).toEqual({ handled: true, resumed: true });
    expect(updateToolMessage).toHaveBeenCalled();
    expect(tryResumeParentFromAsyncTool).toHaveBeenCalled();
  });

  it('reports a missing placeholder instead of swallowing the completion', async () => {
    const { deps, updateToolMessage } = buildDeps();
    deps.messageModel.findMessagePluginByToolCallId = vi.fn(async () => undefined);

    const outcome = await completeDeferredShell(
      { ...deps, placeholderWait: { attempts: 0, intervalMs: 0 } },
      {
        operationId: 'op_1',
        result: { content: 'fast', success: true, toolCallId: 'call_1' },
      },
    );

    // Distinct from `not_deferred_shell`: the caller has to keep this result,
    // because the device will not send it again.
    expect(outcome).toEqual({ handled: false, reason: 'placeholder_missing' });
    expect(updateToolMessage).not.toHaveBeenCalled();
  });

  describe('when no placeholder exists', () => {
    const completion = {
      operationId: 'op_1',
      result: { content: 'fast', success: true, toolCallId: 'call_1' },
    };

    it.each(['operation_gone', 'operation_ended', 'no_step_in_flight', 'wait_expired'] as const)(
      'stops at once when nothing can park the call any more (%s)',
      async (wait) => {
        const { deps, updateToolMessage } = buildDeps();
        const findByCallId = vi.fn(async () => undefined);
        deps.messageModel.findMessagePluginByToolCallId = findByCallId;
        const checkDeferredShellWait = vi.fn(async () => wait);

        const outcome = await completeDeferredShell(
          { ...deps, checkDeferredShellWait, placeholderWait: { attempts: 6, intervalMs: 0 } },
          completion,
        );

        // Permanent: the caller answers 4xx so the device stops resending,
        // instead of a 503 on every resend until the delivery expires.
        expect(outcome).toEqual({ handled: false, reason: 'not_awaiting', wait });
        expect(checkDeferredShellWait).toHaveBeenCalledWith('op_1', 'call_1');
        // One look before the check, one after it — no polling.
        expect(findByCallId).toHaveBeenCalledTimes(2);
        expect(updateToolMessage).not.toHaveBeenCalled();
      },
    );

    it('takes a park that landed while the wait was being checked', async () => {
      // The park writes the row before its step lets go of the lock, so a
      // lock found free means the row (if any) is visible by now.
      const { deps, tryResumeParentFromAsyncTool, updateToolMessage } = buildDeps();
      deps.messageModel.findMessagePluginByToolCallId = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValue(POLL_PLUGIN);

      const outcome = await completeDeferredShell(
        { ...deps, checkDeferredShellWait: async () => 'no_step_in_flight' },
        completion,
      );

      expect(outcome).toEqual({ handled: true, resumed: true });
      expect(updateToolMessage).toHaveBeenCalled();
      expect(tryResumeParentFromAsyncTool).toHaveBeenCalled();
    });

    it("still backfills a finished run's placeholder without asking", async () => {
      // A result landing after an interrupt (or a duplicate delivery) finds its
      // row by call id first; the wait check is only for a row that is not there.
      const { deps, updateToolMessage } = buildDeps();
      const checkDeferredShellWait = vi.fn(async () => 'operation_ended' as const);

      const outcome = await completeDeferredShell({ ...deps, checkDeferredShellWait }, completion);

      expect(outcome).toMatchObject({ handled: true });
      expect(checkDeferredShellWait).not.toHaveBeenCalled();
      expect(updateToolMessage).toHaveBeenCalled();
    });

    it('keeps asking for a resend while a running step may still park it', async () => {
      const { deps } = buildDeps();
      const findByCallId = vi.fn(async () => undefined);
      deps.messageModel.findMessagePluginByToolCallId = findByCallId;
      const checkDeferredShellWait = vi.fn(async () => 'awaiting' as const);

      const outcome = await completeDeferredShell(
        { ...deps, checkDeferredShellWait, placeholderWait: { attempts: 2, intervalMs: 0 } },
        completion,
      );

      expect(outcome).toEqual({ handled: false, reason: 'placeholder_missing' });
      // Asked once, then polled as before.
      expect(checkDeferredShellWait).toHaveBeenCalledTimes(1);
      expect(findByCallId).toHaveBeenCalledTimes(3);
    });

    it('lands the resend once the running step has parked', async () => {
      const { deps, tryResumeParentFromAsyncTool } = buildDeps();
      let parked = false;
      deps.messageModel.findMessagePluginByToolCallId = vi.fn(async () =>
        parked ? POLL_PLUGIN : undefined,
      );
      const withWait = {
        ...deps,
        checkDeferredShellWait: async () => 'awaiting' as const,
        placeholderWait: { attempts: 1, intervalMs: 0 },
      };

      await expect(completeDeferredShell(withWait, completion)).resolves.toEqual({
        handled: false,
        reason: 'placeholder_missing',
      });

      parked = true;
      await expect(completeDeferredShell(withWait, completion)).resolves.toEqual({
        handled: true,
        resumed: true,
      });
      expect(tryResumeParentFromAsyncTool).toHaveBeenCalledTimes(1);
    });
  });

  it('ignores a result for a tool that was never parked', async () => {
    const { deps, updateToolMessage } = buildDeps({
      id: 'msg_other',
      state: null,
      toolCallId: 'x',
    });

    const outcome = await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: { content: 'ok', success: true, toolCallId: 'x' },
    });

    expect(outcome).toEqual({ handled: false, reason: 'not_deferred_shell' });
    expect(updateToolMessage).not.toHaveBeenCalled();
  });

  it('throws when the placeholder cannot be written', async () => {
    // Never resume on a failed backfill: the barrier would read the row as
    // unfulfilled and the run would strand instead of being retried.
    const { deps, tryResumeParentFromAsyncTool } = buildDeps(POLL_PLUGIN, false);

    await expect(
      completeDeferredShell(deps, {
        operationId: 'op_1',
        result: { content: 'ok', success: true, toolCallId: 'call_1' },
      }),
    ).rejects.toThrow(/failed to backfill/);
    expect(tryResumeParentFromAsyncTool).not.toHaveBeenCalled();
  });

  it('reports a placeholder deleted before the write as gone instead of throwing', async () => {
    // `updateToolMessage` matched no row: the message (or its topic) was
    // deleted. A throw would surface as a 5xx and the device would resend the
    // same result until it expires; this failure is permanent.
    const { deps, tryResumeParentFromAsyncTool } = buildDeps(POLL_PLUGIN, false, true);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const outcome = await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: { content: 'ok', success: true, toolCallId: 'call_1' },
    });

    expect(outcome).toEqual({ handled: false, reason: 'placeholder_gone' });
    expect(tryResumeParentFromAsyncTool).not.toHaveBeenCalled();
  });
});

describe('completeDeferredShell background task snapshot', () => {
  const runningTask = {
    description: 'dev server',
    host: { deviceId: 'device-1', kind: 'device' },
    startedAt: 1,
    status: 'running',
    taskId: 'sh-1',
    taskType: 'shell',
    toolName: 'runCommand',
  };
  const pluginWithTask = {
    ...POLL_PLUGIN,
    state: { ...POLL_PLUGIN.state, backgroundTask: runningTask },
  };

  it.each([
    ['completed', { exitCode: 0, running: false }],
    ['failed', { exitCode: 1, running: false }],
    ['stopped', { running: false, signal: 'SIGTERM' }],
  ])('ends the task as %s with the device result', async (status, deviceState) => {
    const { deps, updateToolMessage } = buildDeps(pluginWithTask);

    await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: { content: 'done', state: deviceState, success: true, toolCallId: 'call_1' },
    });

    const written = (updateToolMessage.mock.calls[0] as any[])[1].pluginState.backgroundTask;
    expect(written).toMatchObject({ endedAt: expect.any(Number), status, taskId: 'sh-1' });
  });

  it('leaves the task running when the device reports the command went quiet', async () => {
    const { deps, tryResumeParentFromAsyncTool, updateToolMessage } = buildDeps(pluginWithTask);

    const outcome = await completeDeferredShell(deps, {
      operationId: 'op_1',
      result: {
        content: 'Command is still running but has printed nothing for a while.',
        state: { cursor: '42:0', idle: true, running: true },
        success: true,
        toolCallId: 'call_1',
      },
    });

    const written = (updateToolMessage.mock.calls[0] as any[])[1];
    expect(written.pluginState.backgroundTask).toEqual(runningTask);
    expect(written.pluginState.status).toBe('completed');
    expect(written.content).toContain('printed nothing for a while');
    expect(outcome).toEqual({ handled: true, resumed: true });
    expect(tryResumeParentFromAsyncTool).toHaveBeenCalled();
  });

  it('leaves the task running when the wait expired without a result', async () => {
    const { deps, updateToolMessage } = buildDeps(pluginWithTask);

    await completeDeferredShell(deps, {
      operationId: 'op_1',
      reason: 'timeout',
      result: { content: '', success: false, toolCallId: 'call_1' },
    });

    const written = (updateToolMessage.mock.calls[0] as any[])[1].pluginState.backgroundTask;
    expect(written).toEqual(runningTask);
  });
});
