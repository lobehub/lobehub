import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { topicService } from '@/services/topic';
import { type ChatStore } from '@/store/chat/store';

import { startClientRunHeartbeat } from './clientRunHeartbeat';

const operation = () => ({
  abortController: new AbortController(),
  context: { topicId: 'topic' },
  metadata: { isAborting: false },
  status: 'running',
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('client run heartbeat', () => {
  it('renews the live operation even off screen, retries transient failure and stops when ownership changes', async () => {
    const op = operation();
    const renew = vi
      .spyOn(topicService, 'heartbeatClientRun')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    startClientRunHeartbeat(
      () => ({ operations: { run: op } }) as unknown as ChatStore,
      'topic',
      'run',
    );
    expect(renew).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(renew).toHaveBeenCalledExactlyOnceWith('topic', 'run');
    await vi.advanceTimersByTimeAsync(240_000);
    expect(renew).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['completed', 'failed', 'cancelled', 'aborted', 'aborting', 'moved'])(
    'stops renewing after %s',
    async (state) => {
      const op = operation();
      const renew = vi.spyOn(topicService, 'heartbeatClientRun').mockResolvedValue(true);
      startClientRunHeartbeat(
        () => ({ operations: { run: op } }) as unknown as ChatStore,
        'topic',
        'run',
      );
      if (state === 'aborted') op.abortController.abort();
      else if (state === 'aborting') op.metadata.isAborting = true;
      else if (state === 'moved') op.context.topicId = 'next';
      else op.status = state;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(renew).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
