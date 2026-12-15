import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CallerToolBridge, formatCallerToolResult } from './CallerToolBridge';

afterEach(() => {
  vi.useRealTimers();
});

const setup = (timeoutMs?: number) => {
  const events: AgentStreamEvent[] = [];
  const bridge = new CallerToolBridge('op-1', { emit: (event) => events.push(event), timeoutMs });
  return { bridge, events };
};

describe('CallerToolBridge', () => {
  it('emits a caller_tool_request and resolves with the caller result', async () => {
    const { bridge, events } = setup();
    const result = bridge.pending({
      arguments: { op: 'extrude' },
      name: 'cad_step',
      toolCallId: 'call-1',
    });

    expect(events).toEqual([
      expect.objectContaining({
        data: { arguments: '{"op":"extrude"}', name: 'cad_step', toolCallId: 'call-1' },
        operationId: 'op-1',
        type: 'caller_tool_request',
      }),
    ]);
    expect(bridge.pendingCount).toBe(1);

    bridge.resolve('call-1', { output: 'done' });
    await expect(result).resolves.toEqual({ output: 'done' });
    expect(bridge.pendingCount).toBe(0);
  });

  it('gives up after the timeout and tells the server the call left', async () => {
    vi.useFakeTimers();
    const { bridge, events } = setup(1000);
    const result = bridge.pending({ arguments: {}, name: 'cad_step', toolCallId: 'call-1' });

    await vi.advanceTimersByTimeAsync(1000);

    await expect(result).resolves.toEqual({ cancelReason: 'timeout', cancelled: true });
    expect(events.at(-1)).toMatchObject({
      data: { cancelReason: 'timeout', cancelled: true, toolCallId: 'call-1' },
      type: 'caller_tool_response',
    });
  });

  it('cancels every pending call when the session ends and refuses new ones', async () => {
    const { bridge, events } = setup();
    const a = bridge.pending({ arguments: {}, name: 'a', toolCallId: 'a' });
    const b = bridge.pending({ arguments: {}, name: 'b', toolCallId: 'b' });

    bridge.cancelAll();

    await expect(a).resolves.toEqual({ cancelReason: 'session_ended', cancelled: true });
    await expect(b).resolves.toEqual({ cancelReason: 'session_ended', cancelled: true });
    expect(events.filter((e) => e.type === 'caller_tool_response')).toHaveLength(2);
    await expect(bridge.pending({ arguments: {}, name: 'c' })).resolves.toMatchObject({
      cancelled: true,
    });
  });

  it('ignores a result for an unknown call', () => {
    const { bridge, events } = setup();
    bridge.resolve('missing', { output: 'x' });
    expect(events).toEqual([]);
  });
});

describe('formatCallerToolResult', () => {
  it('returns text then images', () => {
    expect(
      formatCallerToolResult({ images: [{ data: 'AAA', mimeType: 'image/png' }], output: 'ok' }),
    ).toEqual({
      content: [
        { text: 'ok', type: 'text' },
        { data: 'AAA', mimeType: 'image/png', type: 'image' },
      ],
    });
  });

  it('marks a cancelled call as an error the model can read', () => {
    expect(formatCallerToolResult({ cancelReason: 'timeout', cancelled: true })).toMatchObject({
      isError: true,
    });
  });
});
