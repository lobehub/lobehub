import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  beginLoopTiming,
  closeLoopTiming,
  loopApplied,
  loopFrame,
  loopSocketReady,
  loopTextCommitted,
  resumeLoopTiming,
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
    sessionStorage.removeItem('lobehub.loop.browser-clock.v1');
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

  it('continues the original composer clock once across document time origins without storing content', async () => {
    closeLoopTiming('op');
    let tick = 140;
    const clock = {
      timeOrigin: 1_000,
      now: () => tick,
      getEntriesByType: () => [{ type: 'reload' }],
    };
    vi.stubGlobal('performance', clock);
    beginLoopTiming('op', 'private-message', 100, 110, report);
    loopSocketReady('op');
    tick = 160;
    loopFrame('op', event('stream_chunk', { chunkType: 'text', content: 'private-text' }), false);
    tick = 190;
    globalThis.dispatchEvent(new Event('pagehide'));
    const key = 'lobehub.loop.browser-clock.v1';
    expect(sessionStorage.getItem(key)).toContain('"reloadMs":90');
    expect(sessionStorage.getItem(key)).not.toContain('private');
    closeLoopTiming('op');
    clock.timeOrigin = 1200;
    tick = 45;
    resumeLoopTiming('other', report);
    resumeLoopTiming('op', report);
    expect(sessionStorage.getItem(key)).toBeNull();
    loopSocketReady('op');
    vi.advanceTimersByTime(65_000);
    tick = 200;
    loopFrame('op', event('agent_runtime_end'), true);
    tick = 223;
    loopApplied('op');
    await vi.runAllTimersAsync();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({
      requestMs: 10,
      responseMs: 40,
      readyMs: 40,
      frameMs: 60,
      textMs: 60,
      reloadMs: 90,
      terminalMs: 300,
      appliedMs: 323,
    });
    resumeLoopTiming('op', report);
    loopFrame('op', event('agent_runtime_end'), true);
    loopApplied('op');
    await vi.runAllTimersAsync();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it.each(['navigate', 'back_forward', 'malformed', 'future', 'expired'])(
    'discards unrelated or corrupted saved clocks (%s)',
    async (scenario) => {
      const key = 'lobehub.loop.browser-clock.v1';
      closeLoopTiming('op');
      vi.stubGlobal('performance', {
        timeOrigin: 1_000_000_000,
        now: () => 100,
        getEntriesByType: () => [
          { type: ['navigate', 'back_forward'].includes(scenario) ? scenario : 'reload' },
        ],
      });
      const entry = {
        operationId: 'op',
        value: { requestMs: 1, responseMs: 3, reloadMs: 45 },
        origin: scenario === 'future' ? 1_000_001_000 : scenario === 'expired' ? 10 : 1_000_000_000,
      };
      sessionStorage.setItem(key, scenario === 'malformed' ? '[' : JSON.stringify([entry]));
      resumeLoopTiming('op', report);
      loopFrame('op', event('agent_runtime_end'), true);
      loopApplied('op');
      await vi.runAllTimersAsync();
      expect(report).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(key)).toBeNull();
    },
  );

  it('retains an observed terminal frame if navigation interrupts history refresh', async () => {
    loopSocketReady('op');
    vi.advanceTimersByTime(7);
    loopFrame('op', event('stream_chunk', { chunkType: 'text', content: 'private' }), false);
    vi.advanceTimersByTime(12);
    loopFrame('op', event('agent_runtime_end'), true);
    closeLoopTiming('op');
    vi.advanceTimersByTime(5);
    globalThis.dispatchEvent(new Event('pagehide'));
    expect(report).toHaveBeenCalledTimes(1);
    loopApplied('op');
    await vi.runAllTimersAsync();
    expect(report).toHaveBeenCalledExactlyOnceWith({
      requestMs: 10,
      responseMs: 40,
      readyMs: 40,
      frameMs: 47,
      textMs: 47,
      terminalMs: 59,
      exitMs: 64,
    });
    expect(sessionStorage.getItem('lobehub.loop.browser-clock.v1')).toBeNull();
  });

  it('reports application without inventing a paint if the page leaves during the frame wait', async () => {
    loopFrame('op', event('agent_runtime_end'), true);
    loopApplied('op');
    globalThis.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenCalledExactlyOnceWith({
      requestMs: 10,
      responseMs: 40,
      frameMs: 40,
      terminalMs: 40,
      appliedMs: 40,
    });
  });

  it('keeps the clock alive when the browser parks the page in the back-forward cache', async () => {
    loopFrame('op', event('agent_runtime_end'), true);
    globalThis.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    await vi.advanceTimersByTimeAsync(8);
    expect(report).not.toHaveBeenCalled();
    loopApplied('op');
    await vi.runAllTimersAsync();
    expect(report).toHaveBeenCalledExactlyOnceWith({
      requestMs: 10,
      responseMs: 40,
      frameMs: 40,
      terminalMs: 40,
      appliedMs: 48,
    });
  });

  it('does not interrupt the operation when storage is disabled', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('disabled');
    });
    globalThis.dispatchEvent(new Event('pagehide'));
    loopFrame('op', event('agent_runtime_end'), true);
    loopApplied('op');
    await vi.runAllTimersAsync();
    expect(report).toHaveBeenCalledTimes(1);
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
