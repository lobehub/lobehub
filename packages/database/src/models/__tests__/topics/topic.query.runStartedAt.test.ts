import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentOperations, agents, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { TopicModel } from '../../topic';

const userId = 'topic-query-run-started-at-user';
const agentId = 'topic-query-run-started-at-agent';
const serverDB: LobeChatDatabase = await getTestDB();
const topicModel = new TopicModel(serverDB, userId);

describe('TopicModel.query runStartedAt', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.insert(users).values({ id: userId });
    await serverDB.insert(agents).values({ id: agentId, userId });
  });

  afterEach(async () => {
    await serverDB.delete(users);
  });

  // Regression: the agent sidebar reads this list. Client-executed runs
  // (desktop CC, in-browser runtime) create no operation row, so without the
  // topic stamp their running rows showed a spinner and no elapsed clock.
  it('falls back to the topic stamp when the run left no operation row', async () => {
    await serverDB.insert(topics).values([
      {
        agentId,
        id: 't-local',
        metadata: { runStartedAt: '2026-01-05T00:00:00Z' },
        status: 'running',
        title: 'local',
        userId,
      },
      {
        agentId,
        id: 't-both',
        metadata: { runStartedAt: '2026-01-06T00:00:00Z' },
        status: 'running',
        title: 'both',
        userId,
      },
      {
        agentId,
        id: 't-done',
        metadata: { runStartedAt: '2026-01-04T00:00:00Z' },
        status: 'completed',
        title: 'done',
        userId,
      },
    ]);
    await serverDB.insert(agentOperations).values({
      id: 'op-both',
      startedAt: new Date('2026-01-07T00:00:00Z'),
      status: 'running',
      topicId: 't-both',
      userId,
    });

    const { items } = await topicModel.query({ agentId });
    const byId = Object.fromEntries(items.map((t) => [t.id, t]));

    expect(byId['t-local'].runStartedAt).toEqual(new Date('2026-01-05T00:00:00Z'));
    // The server's own record of the run beats the client-reported stamp.
    expect(byId['t-both'].runStartedAt).toEqual(new Date('2026-01-07T00:00:00Z'));
    // A stamp left behind by a finished run must not resurrect a timer.
    expect(byId['t-done'].runStartedAt).toBeNull();
  });

  // Regression: a run the server starts on its own (`lh topic send`, an API
  // call) sets only the topic's `runningOperation` marker; the `running`
  // status is written by a client that follows the run. The sidebar showed no
  // spinner for such a topic until the user opened it.
  it('reports a live run named by the marker of a topic still persisted as active', async () => {
    const marker = (operationId: string) => ({
      runningOperation: { assistantMessageId: 'msg', operationId },
    });
    await serverDB.insert(topics).values([
      {
        agentId,
        id: 't-live',
        metadata: marker('op-live'),
        status: 'active',
        title: 'live',
        userId,
      },
      { agentId, id: 't-null', metadata: marker('op-null'), title: 'null status', userId },
      {
        agentId,
        id: 't-ended',
        metadata: marker('op-ended'),
        status: 'active',
        title: 'ended',
        userId,
      },
      {
        agentId,
        id: 't-stale',
        metadata: marker('op-stale'),
        status: 'active',
        title: 'stale',
        userId,
      },
      {
        agentId,
        id: 't-gone',
        metadata: marker('op-missing'),
        status: 'active',
        title: 'gone',
        userId,
      },
      {
        agentId,
        id: 't-unread',
        metadata: marker('op-unread'),
        status: 'unread',
        title: 'unread',
        userId,
      },
      { agentId, id: 't-idle', status: 'active', title: 'idle', userId },
    ]);
    const startedAt = new Date('2026-01-08T00:00:00Z');
    await serverDB.insert(agentOperations).values([
      { id: 'op-live', startedAt, status: 'running', topicId: 't-live', userId },
      { id: 'op-null', startedAt, status: 'running', topicId: 't-null', userId },
      { id: 'op-ended', startedAt, status: 'completed', topicId: 't-ended', userId },
      {
        createdAt: new Date(Date.now() - 7 * 60 * 60 * 1000),
        id: 'op-stale',
        startedAt,
        status: 'running',
        topicId: 't-stale',
        userId,
      },
      { id: 'op-unread', startedAt, status: 'running', topicId: 't-unread', userId },
    ]);

    const { items } = await topicModel.query({ agentId });
    const byId = Object.fromEntries(items.map((t) => [t.id, t]));

    expect(byId['t-live'].runStartedAt).toEqual(startedAt);
    expect(byId['t-null'].runStartedAt).toEqual(startedAt);
    // A marker whose run is over, aged out, or unknown is not a live run.
    expect(byId['t-ended'].runStartedAt).toBeNull();
    expect(byId['t-stale'].runStartedAt).toBeNull();
    expect(byId['t-gone'].runStartedAt).toBeNull();
    // Attention statuses keep their own meaning.
    expect(byId['t-unread'].runStartedAt).toBeNull();
    expect(byId['t-idle'].runStartedAt).toBeNull();
  });

  // `recordStart` can fail non-fatally while the marker write still lands, so
  // the marker may name an operation that has no row at all.
  // A server-started run parked on an async tool keeps its operation and the
  // topic's marker; it is still the topic's live run.
  it('reports a parked run named by the marker as live', async () => {
    const startedAt = new Date('2026-01-08T00:00:00Z');
    const marker = (operationId: string) => ({
      runningOperation: { assistantMessageId: 'msg', operationId },
    });
    await serverDB.insert(topics).values([
      {
        agentId,
        id: 'p-async',
        metadata: marker('op-p-async'),
        status: 'active',
        title: 'a',
        userId,
      },
      {
        agentId,
        id: 'p-old-idle',
        metadata: marker('op-p-idle'),
        status: 'active',
        title: 'i',
        userId,
      },
    ]);
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000);
    await serverDB.insert(agentOperations).values([
      // Parked states never age out, however old the row.
      {
        createdAt: old,
        id: 'op-p-async',
        startedAt,
        status: 'waiting_for_async_tool',
        topicId: 'p-async',
        userId,
      },
      { createdAt: old, id: 'op-p-idle', startedAt, status: 'idle', topicId: 'p-old-idle', userId },
    ]);

    const { items } = await topicModel.query({ agentId });
    const byId = Object.fromEntries(items.map((t) => [t.id, t]));

    expect(byId['p-async'].runStartedAt).toEqual(startedAt);
    expect(byId['p-old-idle'].runStartedAt).toBeNull();
  });

  // The by-status sidebar pages with `sortBy: 'status'`; a server-started run
  // the client buckets as running must rank with running, or a page full of
  // scheduled/active rows pushes it off the first page.
  it('ranks an active topic with a live run marker with running under status sort', async () => {
    const marker = (operationId: string) => ({
      runningOperation: { assistantMessageId: 'm', operationId },
    });
    await serverDB.insert(topics).values([
      {
        agentId,
        id: 'r-sched',
        status: 'scheduled',
        title: 's',
        updatedAt: new Date('2023-09-01'),
        userId,
      },
      {
        agentId,
        id: 'r-active',
        status: 'active',
        title: 'a',
        updatedAt: new Date('2023-08-01'),
        userId,
      },
      {
        agentId,
        id: 'r-marker',
        metadata: marker('op-rank'),
        status: 'active',
        title: 'm',
        updatedAt: new Date('2023-01-01'),
        userId,
      },
      // A marker whose run is over must not lift the row: it would crowd live
      // rows off the page while the client buckets it as active.
      {
        agentId,
        id: 'r-stale',
        metadata: marker('op-rank-done'),
        status: 'active',
        title: 'x',
        updatedAt: new Date('2023-07-01'),
        userId,
      },
      {
        agentId,
        id: 'r-running',
        status: 'running',
        title: 'r',
        updatedAt: new Date('2023-02-01'),
        userId,
      },
    ]);
    const startedAt = new Date('2026-01-08T00:00:00Z');
    await serverDB.insert(agentOperations).values([
      { id: 'op-rank', startedAt, status: 'running', topicId: 'r-marker', userId },
      { id: 'op-rank-done', startedAt, status: 'completed', topicId: 'r-stale', userId },
    ]);

    const { items } = await topicModel.query({ agentId, sortBy: 'status' });

    expect(items.map((t) => t.id)).toEqual([
      'r-running',
      'r-marker',
      'r-sched',
      'r-active',
      'r-stale',
    ]);
  });

  it('falls back to a fresh marker stamp when no operation row exists', async () => {
    const fresh = new Date(Date.now() - 60_000);
    const marker = (operationId: string, startedAt?: string) => ({
      runningOperation: { assistantMessageId: 'msg', operationId, startedAt },
    });
    await serverDB.insert(topics).values([
      {
        agentId,
        id: 't-orphan',
        metadata: marker('op-x1', fresh.toISOString()),
        status: 'active',
        title: 'orphan',
        userId,
      },
      {
        agentId,
        id: 't-orphan-old',
        metadata: marker('op-x2', new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString()),
        status: 'active',
        title: 'old',
        userId,
      },
      {
        agentId,
        id: 't-orphan-bad',
        metadata: marker('op-x3', 'not a date'),
        status: 'active',
        title: 'bad',
        userId,
      },
      // A row that exists but has ended still wins over the stamp.
      {
        agentId,
        id: 't-x-ended',
        metadata: marker('op-x-ended', fresh.toISOString()),
        status: 'active',
        title: 'ended',
        userId,
      },
    ]);
    await serverDB
      .insert(agentOperations)
      .values([
        { id: 'op-x-ended', startedAt: fresh, status: 'completed', topicId: 't-x-ended', userId },
      ]);

    const { items } = await topicModel.query({ agentId });
    const byId = Object.fromEntries(items.map((t) => [t.id, t]));

    expect(new Date(byId['t-orphan'].runStartedAt as Date).getTime()).toBe(fresh.getTime());
    expect(byId['t-orphan-old'].runStartedAt).toBeNull();
    expect(byId['t-orphan-bad'].runStartedAt).toBeNull();
    expect(byId['t-x-ended'].runStartedAt).toBeNull();
  });
});
