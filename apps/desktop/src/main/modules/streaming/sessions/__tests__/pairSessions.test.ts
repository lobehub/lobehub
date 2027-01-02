import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PAIR_TIMEOUT_MS, type PairPort, PairSessions, type PairStage } from '../pairSessions';
import type { HostHandle } from '../sessionTypes';

const fakePort = () => {
  let listener: ((event: { data: unknown }) => void) | undefined;
  const posted: unknown[] = [];
  const port: PairPort = {
    close: vi.fn(),
    on: (_event, next) => {
      listener = next;
    },
    postMessage: (message) => posted.push(message),
    start: vi.fn(),
  };
  return { deliver: (data: unknown) => listener?.({ data }), port, posted };
};

const setup = () => {
  const host: HostHandle = { kill: vi.fn(), onEvent: vi.fn(), send: vi.fn() };
  const ends = fakePort();
  const open = vi.fn((_deviceId: string, _options: { sessionId?: string }) => ({
    host,
    sessionId: 'session-1',
  }));
  const close = vi.fn();
  const changes: Array<{ deviceId: string; sessionId: string; stage: PairStage }> = [];
  const pairs = new PairSessions({
    close,
    createChannel: () => ({ hostPort: {} as never, port: ends.port }),
    onChange: (change) => changes.push(change),
    open,
    viewerName: () => 'Studio',
  });
  return { changes, close, ends, host, open, pairs };
};

const stages = (changes: Array<{ stage: PairStage }>) => changes.map(({ stage }) => stage);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('PairSessions', () => {
  it('opens a windowless session that only pairs, and shows the digits once both ends signed', () => {
    const { changes, ends, host, open, pairs } = setup();
    expect(pairs.start('mac', { sessionId: 'invited-1' })).toEqual({ sessionId: 'session-1' });
    expect(open).toHaveBeenCalledWith('mac', { sessionId: 'invited-1' });
    expect(host.send).toHaveBeenCalledWith({ type: 'attach-viewer' }, [expect.anything()]);
    expect(ends.posted).toEqual([
      {
        decoders: { h264: false, hevc: false },
        purpose: 'pair',
        type: 'hello',
        viewerName: 'Studio',
        viewport: { height: 1, width: 1 },
      },
    ]);
    ends.deliver({ identity: { pairingCode: '503091', status: 'verified' }, type: 'identity' });
    expect(stages(changes)).toEqual([{ stage: 'connecting' }, { code: '503091', stage: 'code' }]);
  });

  it('is paired once the credential the other end issued is kept, and closes the session', () => {
    const { changes, close, ends, pairs } = setup();
    pairs.start('mac');
    ends.deliver({ message: { state: 'granted', type: 'consent' }, type: 'control' });
    expect(stages(changes).at(-1)).toEqual({ stage: 'connecting' });
    pairs.credentialKept('session-1');
    expect(stages(changes).at(-1)).toEqual({ stage: 'paired' });
    expect(close).toHaveBeenCalledWith('session-1', 'paired');
    expect(ends.port.close).toHaveBeenCalled();
  });

  it('fails as too old when the other end lists its sources or does not sign', () => {
    const listing = setup();
    listing.pairs.start('mac');
    listing.ends.deliver({
      message: { display: { available: true }, simulators: [], type: 'sources' },
      type: 'control',
    });
    expect(stages(listing.changes).at(-1)).toEqual({ reason: 'pair_unsupported', stage: 'failed' });
    expect(listing.close).toHaveBeenCalledWith('session-1', 'pair_unsupported');

    const unsigned = setup();
    unsigned.pairs.start('mac');
    unsigned.ends.deliver({ identity: { status: 'unsigned' }, type: 'identity' });
    expect(stages(unsigned.changes).at(-1)).toEqual({
      reason: 'pair_unsupported',
      stage: 'failed',
    });
  });

  it('fails when the person there refuses, the session ends, nobody answers, or this side cancels', () => {
    const denied = setup();
    denied.pairs.start('mac');
    denied.ends.deliver({ message: { state: 'denied', type: 'consent' }, type: 'control' });
    expect(stages(denied.changes).at(-1)).toEqual({ reason: 'denied', stage: 'failed' });

    const ended = setup();
    ended.pairs.start('mac');
    ended.ends.deliver({ reason: 'target_offline', type: 'ended' });
    expect(stages(ended.changes).at(-1)).toEqual({ reason: 'target_offline', stage: 'failed' });
    expect(ended.close).not.toHaveBeenCalled();

    const silent = setup();
    silent.pairs.start('mac');
    vi.advanceTimersByTime(PAIR_TIMEOUT_MS);
    expect(stages(silent.changes).at(-1)).toEqual({ reason: 'timeout', stage: 'failed' });

    const cancelled = setup();
    cancelled.pairs.start('mac');
    cancelled.pairs.cancel('session-1');
    expect(stages(cancelled.changes).at(-1)).toEqual({ reason: 'cancelled', stage: 'failed' });
    expect(cancelled.close).toHaveBeenCalledWith('session-1', 'pair_cancelled');
    // Nothing reported after it is over.
    cancelled.pairs.credentialKept('session-1');
    expect(stages(cancelled.changes).at(-1)).toEqual({ reason: 'cancelled', stage: 'failed' });
  });
});
