// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createFollowUpModeResolver,
  headEntryFollowUpMode,
  takeLeadingSteers,
} from './entryFollowUpMode';

const mocks = vi.hoisted(() => ({ list: vi.fn(), readFollowUpMode: vi.fn() }));
vi.mock('@/server/services/redis', () => ({ redisService: { steerQueue: { list: mocks.list } } }));
vi.mock('./followUpMode', () => ({ readFollowUpMode: mocks.readFollowUpMode }));

const scope = { threadId: null, topicId: 'tpc-1', userId: 'user-1' };
const entry = (id: string, followUpMode?: 'queue' | 'steer', userId = 'user-1') => ({
  createdAt: 1,
  id,
  userId,
  ...(followUpMode && { followUpMode }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readFollowUpMode.mockResolvedValue('steer');
});

describe('createFollowUpModeResolver', () => {
  it('keeps a follow-up’s own behavior and reads the setting once, only when needed', async () => {
    mocks.readFollowUpMode.mockResolvedValue('queue');
    const resolve = createFollowUpModeResolver({} as any, 'user-1');

    await expect(resolve('steer')).resolves.toBe('steer');
    expect(mocks.readFollowUpMode).not.toHaveBeenCalled();

    await expect(resolve('setting')).resolves.toBe('queue');
    await expect(resolve(undefined)).resolves.toBe('queue');
    expect(mocks.readFollowUpMode).toHaveBeenCalledOnce();
  });
});

describe('takeLeadingSteers', () => {
  const resolve = createFollowUpModeResolver({} as any, 'user-1');

  it('takes the leading steers and stops at the first one sent to queue', async () => {
    const taken = await takeLeadingSteers(
      [entry('a'), entry('b', 'steer'), entry('c', 'queue'), entry('d')],
      resolve,
    );

    expect(taken.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('stops at one that cannot join, and takes one that always steers', async () => {
    const alwaysSteers = (e: { id: string }) => e.id === 'a';
    const canJoin = (e: { id: string }) => e.id !== 'c';

    const taken = await takeLeadingSteers(
      [entry('a', 'queue'), entry('b'), entry('c'), entry('d')],
      resolve,
      canJoin,
      alwaysSteers,
    );

    expect(taken.map((e) => e.id)).toEqual(['a', 'b']);
  });
});

describe('headEntryFollowUpMode', () => {
  it('reads the owner’s first waiting follow-up', async () => {
    mocks.list.mockResolvedValue([entry('x', 'steer', 'other'), entry('a', 'queue'), entry('b')]);

    await expect(headEntryFollowUpMode(scope)).resolves.toBe('queue');
  });

  it('answers `setting` for one that carries no behavior, and nothing for an empty queue', async () => {
    mocks.list.mockResolvedValueOnce([entry('a')]).mockResolvedValueOnce([]);

    await expect(headEntryFollowUpMode(scope)).resolves.toBe('setting');
    await expect(headEntryFollowUpMode(scope)).resolves.toBeUndefined();
  });

  it('lets the setting decide when the queue cannot be read', async () => {
    mocks.list.mockRejectedValue(new Error('redis down'));

    await expect(headEntryFollowUpMode(scope)).resolves.toBe('setting');
  });
});
