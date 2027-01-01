// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { appendBoundFollowUp } from './append';

const mocks = vi.hoisted(() => ({
  append: vi.fn(),
  isRunAlive: vi.fn(),
  queue: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('@/server/services/redis', () => ({
  redisService: { steerQueue: { append: mocks.append, remove: mocks.remove } },
}));
vi.mock('@/server/services/goAgentRuntime/turn/followUps', () => ({
  turnFollowUps: () => ({ queue: mocks.queue }),
}));
vi.mock('./liveRuns', () => ({ isRunAlive: mocks.isRunAlive }));

describe.each([
  ['a turn of the Go engine', `op_1798459200000_agt_a_tpc_b_go_${'1'.repeat(32)}`],
  ['a run of the other engine', 'op_1'],
])('a message handed to %s', (_, operationId) => {
  const give = () =>
    appendBoundFollowUp({ db: {} as never, userId: 'user' }, operationId, {
      entry: { id: 'entry' } as never,
      scope: { threadId: null, topicId: 'topic', userId: 'user' },
    });

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.append.mockResolvedValue(1);
    mocks.queue.mockResolvedValue('queued');
    mocks.isRunAlive.mockResolvedValue(true);
  });

  it('is queued while the run goes on', async () => {
    expect(await give()).toBe('queued');
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('is taken out again when the run ended meanwhile, unless it was read', async () => {
    mocks.isRunAlive.mockResolvedValue(false);
    mocks.remove.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await give()).toBe('ended');
    expect(await give()).toBe('queued');
  });

  // The run has it by then: whoever sent it must not answer it as well.
  it('may have been read when nobody can tell whether the run goes on', async () => {
    mocks.isRunAlive.mockRejectedValueOnce(new Error('no database'));
    expect(await give()).toBe('unknown');
    mocks.isRunAlive.mockResolvedValue(false);
    mocks.remove.mockRejectedValueOnce(new Error('no Redis'));
    expect(await give()).toBe('unknown');
  });
});
