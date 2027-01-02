import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_AGENT_REMOTE_EXEC_TIMEOUT_SEC,
  formatRemoteExecTimeoutMessage,
  parseRemoteExecTimeoutMs,
  REMOTE_EXEC_TIMEOUT_EXIT_CODE,
  resolveEffectiveRemoteExecTimeoutMs,
  startRemoteExecTimeout,
} from './execTimeout';

describe('parseRemoteExecTimeoutMs', () => {
  it('parses zero as 0 (disable) and positive seconds into milliseconds', () => {
    expect(parseRemoteExecTimeoutMs('0')).toBe(0);
    expect(parseRemoteExecTimeoutMs('60')).toBe(60_000);
    expect(parseRemoteExecTimeoutMs('1.5')).toBe(1500);
    expect(parseRemoteExecTimeoutMs(' 105 ')).toBe(105_000);
  });

  it('rejects empty, negative, or non-numeric values', () => {
    expect(parseRemoteExecTimeoutMs('')).toBeNull();
    expect(parseRemoteExecTimeoutMs('   ')).toBeNull();
    expect(parseRemoteExecTimeoutMs('-5')).toBeNull();
    expect(parseRemoteExecTimeoutMs('abc')).toBeNull();
    expect(parseRemoteExecTimeoutMs('Infinity')).toBeNull();
    expect(parseRemoteExecTimeoutMs('NaN')).toBeNull();
  });
});

describe('resolveEffectiveRemoteExecTimeoutMs', () => {
  it('honors explicit timeoutMs first, including 0 to disable inside agent runs', () => {
    const agentEnv = { LOBEHUB_OPERATION_ID: 'op_123' };
    expect(
      resolveEffectiveRemoteExecTimeoutMs({ env: agentEnv, timeoutMs: 30_000, useTty: false }),
    ).toBe(30_000);
    expect(
      resolveEffectiveRemoteExecTimeoutMs({ env: agentEnv, timeoutMs: 0, useTty: false }),
    ).toBeUndefined();
    expect(
      resolveEffectiveRemoteExecTimeoutMs({ env: agentEnv, timeoutMs: 15_000, useTty: true }),
    ).toBe(15_000);
  });

  it('never applies a default timeout to interactive TTY sessions', () => {
    expect(
      resolveEffectiveRemoteExecTimeoutMs({
        env: { LOBEHUB_OPERATION_ID: 'op_123' },
        useTty: true,
      }),
    ).toBeUndefined();
  });

  it('defaults to 105s for non-TTY agent runs and unlimited for standalone CLI runs', () => {
    expect(
      resolveEffectiveRemoteExecTimeoutMs({
        env: { LOBEHUB_OPERATION_ID: 'op_123' },
        useTty: false,
      }),
    ).toBe(DEFAULT_AGENT_REMOTE_EXEC_TIMEOUT_SEC * 1000);
    expect(resolveEffectiveRemoteExecTimeoutMs({ env: {}, useTty: false })).toBeUndefined();
  });

  it('supports LOBEHUB_DEVICE_EXEC_TIMEOUT_SEC override including 0 to disable', () => {
    expect(
      resolveEffectiveRemoteExecTimeoutMs({
        env: { LOBEHUB_DEVICE_EXEC_TIMEOUT_SEC: '45', LOBEHUB_OPERATION_ID: 'op_123' },
        useTty: false,
      }),
    ).toBe(45_000);
    expect(
      resolveEffectiveRemoteExecTimeoutMs({
        env: { LOBEHUB_DEVICE_EXEC_TIMEOUT_SEC: '0', LOBEHUB_OPERATION_ID: 'op_123' },
        useTty: false,
      }),
    ).toBeUndefined();
  });
});

describe('startRemoteExecTimeout', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is a no-op when timeoutMs is omitted or zero', () => {
    const onSignal = vi.fn();
    const onForceClose = vi.fn();
    const ctrl = startRemoteExecTimeout({ onForceClose, onSignal, timeoutMs: 0 });
    vi.advanceTimersByTime(600_000);
    expect(ctrl.didTimeout()).toBe(false);
    expect(onSignal).not.toHaveBeenCalled();
    expect(onForceClose).not.toHaveBeenCalled();
  });

  it('sends TERM, escalates to KILL after grace, and force-closes if still wedged', () => {
    const signals: string[] = [];
    const messages: string[] = [];
    const onForceClose = vi.fn();

    const ctrl = startRemoteExecTimeout({
      hardCloseMs: 500,
      onForceClose,
      onSignal: (sig) => signals.push(sig),
      onTimeoutMessage: (msg) => messages.push(msg),
      termGraceMs: 1000,
      timeoutMs: 2000,
    });

    vi.advanceTimersByTime(1999);
    expect(ctrl.didTimeout()).toBe(false);
    expect(signals).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(ctrl.didTimeout()).toBe(true);
    expect(signals).toEqual(['TERM']);
    expect(messages).toEqual([formatRemoteExecTimeoutMessage(2000)]);
    expect(messages[0]).toContain('timed out after 2s');
    expect(messages[0]).toContain('--timeout');
    expect(messages[0]).toContain('rg');

    vi.advanceTimersByTime(1000);
    expect(signals).toEqual(['TERM', 'KILL']);
    expect(onForceClose).not.toHaveBeenCalled();

    vi.advanceTimersByTime(500);
    expect(onForceClose).toHaveBeenCalledTimes(1);
    expect(REMOTE_EXEC_TIMEOUT_EXIT_CODE).toBe(124);
  });

  it('cancels pending escalation timers when cleared after normal or SIGTERM exit', () => {
    const signals: string[] = [];
    const onForceClose = vi.fn();

    const ctrl = startRemoteExecTimeout({
      hardCloseMs: 500,
      onForceClose,
      onSignal: (sig) => signals.push(sig),
      termGraceMs: 1000,
      timeoutMs: 2000,
    });

    vi.advanceTimersByTime(2000);
    expect(signals).toEqual(['TERM']);

    // Remote process exited promptly on SIGTERM.
    ctrl.clear();
    vi.advanceTimersByTime(5000);
    expect(signals).toEqual(['TERM']);
    expect(onForceClose).not.toHaveBeenCalled();
  });
});
