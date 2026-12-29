import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  beginTurnTiming,
  closeTurnTiming,
  resumeTurnTiming,
  turnApplied,
  turnFrame,
  turnSocketReady,
  turnTextCommitted,
} from './turnBrowserTiming';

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
    beginTurnTiming('op', 'bubble', 0, 10, report);
  });
  afterEach(() => {
    sessionStorage.removeItem('lobehub.turn.browser-clock.v1');
    closeTurnTiming('op');
    vi.runAllTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps the first events through reconnect, distinct from React paint and terminal application', async () => {
    turnSocketReady('op');
    vi.advanceTimersByTime(5);
    turnFrame('op', event('stream_start', { assistantMessage: { id: 'actual' } }), false);
    expect(turnTextCommitted('bubble')).toBeUndefined();
    turnFrame('op', event('stream_chunk', { chunkType: 'reasoning', content: 'private' }), false);
    vi.advanceTimersByTime(8);
    turnSocketReady('op');
    turnFrame('op', event('stream_chunk', { chunkType: 'text', content: 'private' }), false);
    turnTextCommitted('actual');
    vi.advanceTimersByTime(1);
    turnFrame('op', event('agent_runtime_end'), true);
    closeTurnTiming('op');
    vi.advanceTimersByTime(2);
    turnApplied('op');
    expect(report).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30);
    turnApplied('op');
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
    turnTextCommitted('bubble')?.();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    expect(turnTextCommitted('bubble')).toBeUndefined();
    turnFrame('op', event('error'), true);
    turnApplied('op');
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
    expect(turnTextCommitted('bubble')).toBeUndefined();
    beginTurnTiming('op', 'bubble', 0, 4, report);
    turnSocketReady('op');
    vi.advanceTimersByTime(3_600_000);
    const cancel = turnTextCommitted('bubble');
    expect(cancel).toBeTypeOf('function');
    cancel?.();
  });

  it('continues the original composer clock once across document time origins without storing content', async () => {
    closeTurnTiming('op');
    let tick = 140;
    const clock = {
      timeOrigin: 1_000,
      now: () => tick,
      getEntriesByType: () => [{ type: 'reload' }],
    };
    vi.stubGlobal('performance', clock);
    beginTurnTiming('op', 'private-message', 100, 110, report);
    turnSocketReady('op');
    tick = 160;
    turnFrame('op', event('stream_chunk', { chunkType: 'text', content: 'private-text' }), false);
    tick = 190;
    globalThis.dispatchEvent(new Event('pagehide'));
    const key = 'lobehub.turn.browser-clock.v1';
    expect(sessionStorage.getItem(key)).toContain('"reloadMs":90');
    expect(sessionStorage.getItem(key)).not.toContain('private');
    closeTurnTiming('op');
    clock.timeOrigin = 1200;
    tick = 45;
    resumeTurnTiming('other', report);
    resumeTurnTiming('op', report);
    expect(sessionStorage.getItem(key)).toBeNull();
    turnSocketReady('op');
    vi.advanceTimersByTime(65_000);
    tick = 200;
    turnFrame('op', event('agent_runtime_end'), true);
    tick = 223;
    turnApplied('op');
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
    resumeTurnTiming('op', report);
    turnFrame('op', event('agent_runtime_end'), true);
    turnApplied('op');
    await vi.runAllTimersAsync();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it.each(['navigate', 'back_forward', 'malformed', 'future', 'expired'])(
    'discards unrelated or corrupted saved clocks (%s)',
    async (scenario) => {
      const key = 'lobehub.turn.browser-clock.v1';
      closeTurnTiming('op');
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
      resumeTurnTiming('op', report);
      turnFrame('op', event('agent_runtime_end'), true);
      turnApplied('op');
      await vi.runAllTimersAsync();
      expect(report).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(key)).toBeNull();
    },
  );

  it('retains an observed terminal frame if navigation interrupts history refresh', async () => {
    turnSocketReady('op');
    vi.advanceTimersByTime(7);
    turnFrame('op', event('stream_chunk', { chunkType: 'text', content: 'private' }), false);
    vi.advanceTimersByTime(12);
    turnFrame('op', event('agent_runtime_end'), true);
    closeTurnTiming('op');
    vi.advanceTimersByTime(5);
    globalThis.dispatchEvent(new Event('pagehide'));
    expect(report).toHaveBeenCalledTimes(1);
    turnApplied('op');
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
    expect(sessionStorage.getItem('lobehub.turn.browser-clock.v1')).toBeNull();
  });

  it('reports application without inventing a paint if the page leaves during the frame wait', async () => {
    turnFrame('op', event('agent_runtime_end'), true);
    turnApplied('op');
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
    turnFrame('op', event('agent_runtime_end'), true);
    globalThis.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    await vi.advanceTimersByTimeAsync(8);
    expect(report).not.toHaveBeenCalled();
    turnApplied('op');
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
    turnFrame('op', event('agent_runtime_end'), true);
    turnApplied('op');
    await vi.runAllTimersAsync();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('discards an abandoned run and never reports another tab or an unmeasured turn', async () => {
    closeTurnTiming('op');
    turnFrame('op', event('agent_runtime_end'), true);
    turnApplied('op');
    turnApplied('other');
    await vi.runAllTimersAsync();
    expect(report).not.toHaveBeenCalled();
  });
});
