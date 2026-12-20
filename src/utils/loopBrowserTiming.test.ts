import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  beginLoopTiming,
  closeLoopTiming,
  loopApplied,
  loopFrame,
  loopSocketReady,
  loopTextCommitted,
} from './loopBrowserTiming';

const event = (type: AgentStreamEvent['type'], data = {}): AgentStreamEvent => ({
  type,
  data,
  operationId: 'op',
  stepIndex: 0,
  timestamp: 0,
});
const report = vi.fn(async () => {});

describe('composer browser clock', () => {
  beforeEach(() => {
    report.mockClear();
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    vi.advanceTimersByTime(40);
    beginLoopTiming('op', 'bubble', 0, 10, report);
  });
  afterEach(() => {
    closeLoopTiming('op');
    vi.runAllTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps the first events through reconnect, distinct from React paint and terminal application', async () => {
    loopSocketReady('op');
    vi.advanceTimersByTime(5);
    loopFrame('op', event('stream_start', { assistantMessage: { id: 'actual' } }), false);
    expect(loopTextCommitted('bubble')).toBeUndefined();
    loopFrame('op', event('stream_chunk', { chunkType: 'reasoning', content: 'private' }), false);
    vi.advanceTimersByTime(8);
    loopSocketReady('op');
    loopFrame('op', event('stream_chunk', { chunkType: 'text', content: 'private' }), false);
    loopTextCommitted('actual');
    vi.advanceTimersByTime(1);
    loopFrame('op', event('agent_runtime_end'), true);
    closeLoopTiming('op');
    vi.advanceTimersByTime(2);
    loopApplied('op');
    expect(report).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30);
    loopApplied('op');
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({
      requestMs: 10,
      responseMs: 40,
      readyMs: 40,
      frameMs: 45,
      textMs: 53,
      paintMs: 85,
      terminalMs: 54,
      appliedMs: 56,
    });
  });

  it('skips hidden or unmounted placeholders and reports no fabricated paint or socket offsets', async () => {
    loopTextCommitted('bubble')?.();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    expect(loopTextCommitted('bubble')).toBeUndefined();
    loopFrame('op', event('error'), true);
    loopApplied('op');
    await vi.runAllTimersAsync();
    expect(report).toHaveBeenCalledWith({
      requestMs: 10,
      responseMs: 40,
      frameMs: 40,
      terminalMs: 40,
      appliedMs: 40,
    });
  });

  it('releases unconnected samples while retaining live long-running turns', () => {
    vi.advanceTimersByTime(60_000);
    expect(loopTextCommitted('bubble')).toBeUndefined();
    beginLoopTiming('op', 'bubble', 0, 4, report);
    loopSocketReady('op');
    vi.advanceTimersByTime(3_600_000);
    const cancel = loopTextCommitted('bubble');
    expect(cancel).toBeTypeOf('function');
    cancel?.();
  });

  it('discards an abandoned run and never reports another tab or an unmeasured turn', async () => {
    closeLoopTiming('op');
    loopFrame('op', event('agent_runtime_end'), true);
    loopApplied('op');
    loopApplied('other');
    await vi.runAllTimersAsync();
    expect(report).not.toHaveBeenCalled();
  });
});
