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
  const stored = (at: number) => ({ ...notice('first_chunk', at), state: 'first_chunk' as const });
  const socket = (initial?: ReturnType<typeof stored>) => {
    const listeners: Record<string, (event?: any) => void> = {};
    const read = vi.fn<() => Promise<{ modelWait?: ReturnType<typeof stored> | null }>>();
    const wait = vi.fn(tracker());
    const client = {
      on: (name: string, listener: (event?: any) => void) => (listeners[name] = listener),
    };
    rereadModelWait('op', client, wait, read, initial);
    return {
      connect: async () => {
        listeners.connected();
        await new Promise((resolve) => setTimeout(resolve));
      },
      emit: wait,
      read,
      receive: (news: AgentStreamEvent) => {
        listeners.agent_event(news);
        wait(news);
      },
    };
  };

  it('asks what it missed, and the first connection does not', async () => {
    const { connect, read } = socket();
    read.mockResolvedValue({ modelWait: stored(50) });
    await connect();
    expect(read).not.toHaveBeenCalled();
    await connect();
    expect(shown).toMatchObject({ stage: 'first_chunk' });
  });

  it.each(['that it received', 'that it began with', 'that it read before'])(
    'takes a notice back %s and that is over by now',
    async (from) => {
      const { connect, read, receive } = socket(
        from === 'that it began with' ? stored(50) : undefined,
      );
      await connect();
      if (from === 'that it received') receive(told('first_chunk', 50));
      if (from === 'that it read before') {
        read.mockResolvedValueOnce({ modelWait: stored(50) });
        await connect();
      }
      expect(shown).toMatchObject({ stage: 'first_chunk' });

      read.mockResolvedValueOnce({ modelWait: null });
      await connect();
      expect(shown).toBeUndefined();
      // The next one is news again.
      receive(told('stream_idle', 90));
      expect(shown).toMatchObject({ stage: 'stream_idle' });
    },
  );

  it('keeps a notice that nobody can tell about, or that came during the read', async () => {
    const { connect, read, receive } = socket();
    await connect();
    receive(told('first_chunk', 50));
    read.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('NOT_FOUND'));
    await connect();
    await connect();
    expect(shown).toMatchObject({ stage: 'first_chunk' });

    read.mockImplementationOnce(async () => {
      receive(told('stream_idle', 90));
      return { modelWait: null };
    });
    await connect();
    expect(shown).toMatchObject({ stage: 'stream_idle' });
    read.mockResolvedValueOnce({ modelWait: null });
    await connect();
    expect(shown).toBeUndefined();

    // The same when the answer has an older notice.
    read.mockImplementationOnce(async () => {
      receive(told('stream_idle', 190));
      return { modelWait: stored(150) };
    });
    await connect();
    read.mockResolvedValueOnce({ modelWait: null });
    await connect();
    expect(shown).toBeUndefined();
  });

  it.each([
    ['an older one', 20],
    ['the same one', 50],
  ])('takes a notice back although the gateway replays %s', async (_, at) => {
    const { connect, read, receive } = socket(stored(50));
    await connect();
    receive(told('first_chunk', at));
    read.mockImplementationOnce(async () => {
      receive(told('first_chunk', at));
      return { modelWait: null };
    });
    await connect();
    expect(shown).toBeUndefined();
  });

  it('does not take the notice of a member of the run for its own', async () => {
    const { connect, emit, read, receive } = socket();
    await connect();
    receive({ ...told('first_chunk', 50), operationId: 'member' });
    emit.mockClear();
    read.mockResolvedValueOnce({ modelWait: null });
    await connect();
    expect(emit).not.toHaveBeenCalled();
  });
});
