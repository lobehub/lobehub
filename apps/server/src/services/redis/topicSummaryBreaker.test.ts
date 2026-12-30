import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryRedis } from './memoryRedis.fake';
import { topicSummaryBreaker } from './topicSummaryBreaker';

const redis = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('./client', () => ({ getRedisServiceClient: async () => redis.client }));

const MINUTE = 60_000;
const target = { model: 'gemini', provider: 'own', userId: 'user-1' };
const fail = (times: number) =>
  Promise.all(Array.from({ length: times }, () => topicSummaryBreaker.recordFailure(target)));

describe('topicSummaryBreaker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T04:00:00Z'));
    redis.client = createMemoryRedis();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens on the third failure in a row and lets one probe through after the cooldown', async () => {
    await fail(2);
    expect(await topicSummaryBreaker.acquire(target)).toBe('closed');
    expect(await topicSummaryBreaker.recordFailure(target)).toBe(30 * MINUTE);
    expect(await topicSummaryBreaker.acquire(target)).toBe('open');

    vi.advanceTimersByTime(30 * MINUTE);
    expect(await topicSummaryBreaker.state(target)).toBe('half-open');
    expect(
      await Promise.all([topicSummaryBreaker.acquire(target), topicSummaryBreaker.acquire(target)]),
    ).toEqual(['half-open', 'open']);
  });

  it('doubles the cooldown on every failed probe, up to a day', async () => {
    await fail(3);
    const cooldowns: unknown[] = [];
    let previous = 30 * MINUTE;
    for (let i = 0; i < 7; i += 1) {
      vi.advanceTimersByTime(previous);
      expect(await topicSummaryBreaker.acquire(target)).toBe('half-open');
      previous = (await topicSummaryBreaker.recordFailure(target))!;
      cooldowns.push(previous / MINUTE / 60);
    }
    expect(cooldowns).toEqual([1, 2, 4, 8, 16, 24, 24]);
  });

  it('counts calls that fail together as one opening', async () => {
    await fail(2);
    expect((await fail(3)).filter(Boolean)).toEqual([30 * MINUTE]);

    vi.advanceTimersByTime(30 * MINUTE);
    expect(await topicSummaryBreaker.recordFailure(target)).toBe(60 * MINUTE);
  });

  it('starts over once the provider answered', async () => {
    await fail(2);
    await topicSummaryBreaker.reset(target);
    await fail(2);
    expect(await topicSummaryBreaker.state(target)).toBe('closed');

    await fail(1);
    vi.advanceTimersByTime(30 * MINUTE);
    await topicSummaryBreaker.reset(target);
    expect(await topicSummaryBreaker.state(target)).toBe('closed');
    expect((await fail(3)).at(-1)).toBe(30 * MINUTE);
  });

  it('frees the place of a probe that never reported back', async () => {
    await fail(3);
    vi.advanceTimersByTime(30 * MINUTE);
    await topicSummaryBreaker.acquire(target);

    vi.advanceTimersByTime(10 * MINUTE);
    expect(await topicSummaryBreaker.acquire(target)).toBe('half-open');
  });

  it.each([
    ['user', { userId: 'user-2' }],
    ['workspace', { workspaceId: 'ws-1' }],
    ['provider', { provider: 'other' }],
    ['model', { model: 'other' }],
    ['provider and model split', { model: 'x:gemini', provider: 'own' }],
  ])('keeps another %s apart', async (_, change) => {
    await fail(3);
    expect(await topicSummaryBreaker.state({ ...target, ...change })).toBe('closed');
  });

  it('stays closed without Redis and when a command fails', async () => {
    const reject = async () => {
      throw new Error('timeout');
    };
    for (const client of [null, { del: reject, incr: reject, mget: reject, set: reject }]) {
      redis.client = client;
      expect((await fail(4)).every((cooldown) => cooldown === undefined)).toBe(true);
      expect(await topicSummaryBreaker.acquire(target)).toBe('closed');
      await topicSummaryBreaker.reset(target);
    }
  });
});
