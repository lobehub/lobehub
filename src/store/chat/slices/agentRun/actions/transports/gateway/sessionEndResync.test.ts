import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { describe, expect, it, vi } from 'vitest';

import { createSessionEndResync } from './sessionEndResync';

const setup = () => {
  const pushed: AgentStreamEvent[] = [];
  const resync = createSessionEndResync('op-1', (event) => pushed.push(event));
  const reasons = () => pushed.map((event) => (event.data as { reason: string }).reason);
  return { pushed, reasons, resync };
};

describe('createSessionEndResync', () => {
  it('queues a notify_update for this operation', () => {
    vi.useFakeTimers({ now: 1000 });
    const { pushed, resync } = setup();

    resync.queue('silent_end');

    expect(pushed).toEqual([
      {
        data: { reason: 'silent_end' },
        operationId: 'op-1',
        stepIndex: 0,
        timestamp: 1000,
        type: 'notify_update',
      },
    ]);
    vi.useRealTimers();
  });

  it('reads once for a gapped resume that ends right away', () => {
    const { reasons, resync } = setup();

    resync.queue('resume_gap');
    resync.onSessionComplete({ sessionCompleted: false, terminalReceived: false });

    expect(reasons()).toEqual(['resume_gap']);
  });

  it('reads again once an event arrived after the queued resync', () => {
    const { reasons, resync } = setup();

    resync.queue('resume_gap');
    resync.observeEvent();
    resync.onSessionComplete({ sessionCompleted: false, terminalReceived: false });

    expect(reasons()).toEqual(['resume_gap', 'session_complete']);
  });

  it('leaves a session settled by its terminal frame, or already completed, alone', () => {
    const { pushed, resync } = setup();

    resync.onSessionComplete({ sessionCompleted: false, terminalReceived: true });
    resync.onSessionComplete({ sessionCompleted: true, terminalReceived: false });

    expect(pushed).toEqual([]);
  });
});
