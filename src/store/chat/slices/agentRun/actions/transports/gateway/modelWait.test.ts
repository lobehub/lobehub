import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { ModelWaitChange } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatStore } from '@/store/chat/store';

import { createModelWaitTracker, modelWaitEvent, rereadModelWait } from './modelWait';

const now = 1_000_000;
const updateOperationMetadata = vi.fn();
let shown: unknown;
const tracker = () =>
  createModelWaitTracker(
    () => ({ updateOperationMetadata }) as unknown as ChatStore,
    () => ['local', 'answer'],
  );
const notice = (state: ModelWaitChange['state'], at: number, elapsedMs = 120_000) => ({
  at,
  elapsedMs,
  since: at - elapsedMs,
  state,
});
const told = (...news: Parameters<typeof notice>) => modelWaitEvent('op', notice(...news));
const event = (type: AgentStreamEvent['type'], timestamp: number) => ({
  data: {},
  timestamp,
  type,
});

beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ['Date'] });
  shown = undefined;
  updateOperationMetadata.mockReset().mockImplementation((id, { modelWait }) => {
    expect(id).toBe('local');
    shown = modelWait;
  });
});

describe('a model that keeps a run waiting', () => {
  it('is shown from when the server says it began, whatever this clock says', () => {
    tracker()(told('first_chunk', 50, 180_000));
    expect(shown).toEqual({ messageId: 'answer', stage: 'first_chunk', startedAt: now - 180_000 });
  });

  it.each(['resumed', 'ended'] as const)('is not shown any more once it %s', (state) => {
    const wait = tracker();
    wait(told('too_slow', 50));
    wait(told(state, 60));
    expect(shown).toBeUndefined();
    // The same notice again, as a window that reconnects gets it.
    wait(told('too_slow', 50));
    expect(shown).toBeUndefined();
  });

  it('counts on when the same notice is read again', () => {
    const wait = tracker();
    wait(told('stream_idle', 50, 120_000));
    wait(told('stream_idle', 50, 240_000));
    expect(shown).toMatchObject({ startedAt: now - 240_000 });
    wait(told('stream_idle', 50, 120_000));
    expect(shown).toMatchObject({ startedAt: now - 240_000 });
  });

  it('does not come back for a request that was followed by another one', () => {
    const wait = tracker();
    wait(event('stream_start', 100));
    wait(told('first_chunk', 90));
    expect(shown).toBeUndefined();
    wait(told('first_chunk', 220));
    expect(shown).toMatchObject({ stage: 'first_chunk' });
    wait(event('stream_start', 300));
    expect(shown).toBeUndefined();
  });

  it('is over with new output, unless that only is too slow', () => {
    const wait = tracker();
    wait(told('stream_idle', 50));
    wait(event('stream_chunk', 60));
    expect(shown).toBeUndefined();
    wait(told('stream_idle', 55));
    expect(shown).toBeUndefined();

    wait(told('too_slow', 58));
    wait(event('stream_chunk', 70));
    expect(shown).toMatchObject({ stage: 'too_slow' });
    wait(event('stream_end', 80));
    expect(shown).toBeUndefined();
  });

  it('stays while the gateway replays what came before it', () => {
    const wait = tracker();
    wait(told('stream_idle', 50));
    wait(event('stream_start', 10));
    wait(event('stream_chunk', 20));
    // Taken from a snapshot, so from no moment at all.
    wait(event('stream_start', 0));
    expect(shown).toMatchObject({ stage: 'stream_idle' });
  });
});

describe('a socket that was away', () => {
  it('asks what it missed, and the first connection does not', async () => {
    let connected = () => {};
    const emit = vi.fn();
    const modelWait = { ...notice('first_chunk', 50), state: 'first_chunk' as const };
    const read = vi.fn().mockResolvedValue({ modelWait });
    rereadModelWait('op', { on: (_, listener) => (connected = listener) }, emit, read);

    connected();
    expect(read).not.toHaveBeenCalled();
    connected();
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(modelWaitEvent('op', modelWait)));

    read.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('NOT_FOUND'));
    connected();
    connected();
    await Promise.resolve();
    expect(emit).toHaveBeenCalledTimes(1);
  });
});
