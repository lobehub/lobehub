import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { topicService } from '@/services/topic';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import { getHomeStoreState } from '@/store/home';
import { userProfileSelectors } from '@/store/user/selectors';
import { type ChatTopic } from '@/types/topic';

import { useChatStore } from '../../../store';
import { topicSelectors } from '../selectors';

const agentId = 'agent-recovery';
const key = topicMapKey({ agentId });
const row = (id: string, minutes = 56): ChatTopic => ({
  createdAt: Date.now() - minutes * 60_000,
  id,
  metadata: { runStartedAt: new Date().toISOString() },
  sessionId: agentId,
  status: 'running',
  title: 'Interrupted turn',
  updatedAt: Date.now() - minutes * 60_000,
});
const page = (items: ChatTopic[]) => ({
  currentPage: 0,
  hasMore: false,
  items,
  pageSize: 20,
  total: items.length,
});
const get = useChatStore.getState;
const sweep = () => get().cleanupStaleRunningTopics({ loadedOnly: true });

beforeEach(() => {
  useChatStore.setState({
    activeAgentId: agentId,
    activeGroupId: undefined,
    operations: {},
    topicDataMap: {},
    topicDetailMap: {},
  });
  vi.spyOn(topicService, 'queryTopics').mockResolvedValue([]);
  vi.spyOn(getHomeStoreState(), 'refreshAgentList').mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('persistent topic recovery', () => {
  it('retires a 56-minute spinner in all loaded copies with no live local operation', async () => {
    const topic = row('orphan');
    const group = topicMapKey({ groupId: 'g' });
    useChatStore.setState({ topicDataMap: { [key]: page([topic]), [group]: page([topic]) } });
    const recover = vi
      .spyOn(topicService, 'recoverStaleRun')
      .mockResolvedValue({ recovered: true, status: 'active' });
    const write = vi.spyOn(topicService, 'updateTopic');
    expect(topicSelectors.hasPersistedRunningTopic(get())).toBe(true);
    expect(await sweep()).toBe(1);
    expect(recover).toHaveBeenCalledExactlyOnceWith(topic.id);
    expect(topicService.queryTopics).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    for (const bucket of [key, group]) {
      expect(get().topicDataMap[bucket].items[0]).toMatchObject({
        status: 'active',
        runStartedAt: null,
      });
    }
    expect(topicSelectors.hasPersistedRunningTopic(get())).toBe(false);
  });

  it.each([false, true])(
    'hands off the accepted lease without refetch (pending start %s)',
    async (pending) => {
      const topic = row('queued-' + pending);
      useChatStore.setState({ topicDataMap: { [key]: page([topic]) } });
      const clientRun = { id: 'first', heartbeatAt: new Date().toISOString() };
      const write = vi
        .spyOn(topicService, 'updateTopic')
        .mockImplementation(
          async (_id, _value, options) =>
            [{ metadata: { clientRun: { ...clientRun, id: options?.clientRunId } } }] as Awaited<
              ReturnType<typeof topicService.updateTopic>
            >,
        );
      const start = (clientRunId: string) =>
        get().updateTopicStatus({ agentId, topicId: topic.id, status: 'running', clientRunId });
      const first = start('first');
      if (!pending) await first;
      await Promise.all([first, start('next')]);
      expect(write).toHaveBeenLastCalledWith(
        topic.id,
        { status: 'running' },
        expect.objectContaining({ clientRunId: 'next', previousClientRunId: 'first' }),
      );
      await start('third');
      expect(write).toHaveBeenLastCalledWith(
        topic.id,
        { status: 'running' },
        expect.objectContaining({ clientRunId: 'third', previousClientRunId: 'next' }),
      );
      expect(topicService.queryTopics).not.toHaveBeenCalled();
    },
  );

  it.each(['detail', 'unloaded'])(
    'passes the accepted lease to a queued turn with a %s topic',
    async (source) => {
      const topic = row('lease-' + source);
      if (source === 'detail') useChatStore.setState({ topicDetailMap: { [topic.id]: topic } });
      const write = vi.spyOn(topicService, 'updateTopic').mockImplementation(
        async (_id, patch, options) =>
          [
            {
              metadata:
                patch.status === 'running'
                  ? {
                      clientRun: {
                        id: options?.clientRunId,
                        heartbeatAt: new Date().toISOString(),
                      },
                    }
                  : {},
            },
          ] as Awaited<ReturnType<typeof topicService.updateTopic>>,
      );
      const update = (clientRunId: string, status: 'active' | 'running' = 'running') =>
        get().updateTopicStatus({ agentId, topicId: topic.id, status, clientRunId });
      await update('first');
      await update('second');
      expect(write).toHaveBeenLastCalledWith(
        topic.id,
        { status: 'running' },
        expect.objectContaining({ previousClientRunId: 'first' }),
      );
      await update('second', 'active');
      await update('third');
      expect(write).toHaveBeenLastCalledWith(
        topic.id,
        { status: 'running' },
        expect.objectContaining({ previousClientRunId: undefined }),
      );
    },
  );

  it.each([false, true])(
    'preserves the handoff on delayed settlement (failed: %s)',
    async (failed) => {
      const topicId = 'settling-' + failed;
      const write = vi
        .spyOn(topicService, 'updateTopic')
        .mockImplementation(
          async (_id, _patch, options) =>
            [{ metadata: { clientRun: { id: options?.clientRunId } } }] as Awaited<
              ReturnType<typeof topicService.updateTopic>
            >,
        );
      const update = (clientRunId: string, status: 'running' | 'active') =>
        get().updateTopicStatus({ agentId, topicId, clientRunId, status });
      await update('first', 'running');
      if (failed) {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        write.mockRejectedValueOnce(new Error('offline'));
        await update('first', 'active');
        await update('next', 'running');
      } else {
        await Promise.all([update('first', 'active'), update('next', 'running')]);
      }
      expect(write).toHaveBeenCalledWith(
        topicId,
        { status: 'running' },
        expect.objectContaining({ clientRunId: 'next', previousClientRunId: 'first' }),
      );
    },
  );

  it('does not probe running topics owned by other workspace members', async () => {
    vi.spyOn(userProfileSelectors, 'userId').mockReturnValue('me');
    const recover = vi.spyOn(topicService, 'recoverStaleRun').mockResolvedValue(null);
    useChatStore.setState({
      topicDataMap: { [key]: page([{ ...row('sidebar'), userId: 'someone' }]) },
    });
    vi.mocked(topicService.queryTopics).mockResolvedValue([
      { ...row('shared'), userId: 'someone' },
      { ...row('own'), userId: 'me' },
    ]);
    await get().cleanupStaleRunningTopics();
    expect(recover).toHaveBeenCalledExactlyOnceWith('own');
  });

  it('skips read-only guest runs even when the agent owner is the current user', async () => {
    vi.spyOn(userProfileSelectors, 'userId').mockReturnValue('me');
    const recover = vi.spyOn(topicService, 'recoverStaleRun').mockResolvedValue(null);
    const channelTopic = (id: string, forGuest: boolean): ChatTopic => ({
      ...row(id),
      channelRun: {
        channel: { id: 'channel', projectId: null, title: 'Channel' },
        forGuest,
        preview: null,
        requester: null,
        thread: null,
      },
      metadata: undefined,
      userId: 'me',
    });
    useChatStore.setState({
      topicDataMap: {
        [key]: page([channelTopic('guest', true), channelTopic('channel-own', false)]),
      },
    });

    await sweep();

    expect(recover).toHaveBeenCalledExactlyOnceWith('channel-own');
    useChatStore.setState({ topicDataMap: { [key]: page([channelTopic('guest', true)]) } });
    expect(topicSelectors.hasPersistedRunningTopic(get())).toBe(false);
  });

  it('registers a new run even if the previous one left the topic running', async () => {
    const topic = row('still-running');
    topic.metadata = { clientRun: { heartbeatAt: new Date().toISOString(), id: 'previous' } };
    useChatStore.setState({ topicDataMap: { [key]: page([topic]) } });
    const write = vi.spyOn(topicService, 'updateTopic').mockResolvedValue([]);
    await get().updateTopicStatus({
      agentId,
      clientRunId: 'new-run',
      status: 'running',
      topicId: topic.id,
    });
    expect(write).toHaveBeenCalledWith(
      topic.id,
      { status: 'running' },
      expect.objectContaining({ clientRunId: 'new-run', previousClientRunId: 'previous' }),
    );
  });

  it('does not poll a fresh topic, an approval, or a live local run', async () => {
    const recover = vi.spyOn(topicService, 'recoverStaleRun');
    useChatStore.setState({
      topicDataMap: {
        [key]: page([
          row('fresh', 1),
          { ...row('approval'), status: 'waitingForHuman' },
          row('local'),
        ]),
      },
    });
    get().startOperation({ context: { agentId, topicId: 'local' }, type: 'execAgentRuntime' });
    expect(await sweep()).toBe(0);
    expect(recover).not.toHaveBeenCalled();
    expect(topicService.queryTopics).not.toHaveBeenCalled();
  });

  it('never probes healthy Gateway runs between five minutes and two hours', async () => {
    const runningOperation = { assistantMessageId: 'message', operationId: 'gateway' };
    const gateway = (minutes: number) => ({
      ...row('gateway-' + minutes, minutes),
      metadata: { runningOperation },
    });
    useChatStore.setState({ topicDataMap: { [key]: page([gateway(5), gateway(119)]) } });
    vi.mocked(topicService.queryTopics).mockResolvedValue([gateway(60)]);
    const recover = vi.spyOn(topicService, 'recoverStaleRun').mockResolvedValue(null);

    await get().cleanupStaleRunningTopics();
    await sweep();
    expect(recover).not.toHaveBeenCalled();

    useChatStore.setState({ topicDataMap: { [key]: page([gateway(120)]) } });
    await sweep();
    expect(recover).toHaveBeenCalledExactlyOnceWith('gateway-120');
  });

  it('respects scheduled starts, callback reservations and the legacy placeholder window', async () => {
    const now = new Date().toISOString();
    const callback = (reservedAt: string) => ({
      ...row(reservedAt, 125),
      metadata: { taskCallbackReservation: { messageId: 'callback', reservedAt } },
    });
    const expired = new Date(Date.now() - 5 * 60_000).toISOString();
    const recover = vi.spyOn(topicService, 'recoverStaleRun').mockResolvedValue(null);
    useChatStore.setState({
      topicDataMap: {
        [key]: page([
          {
            ...row('scheduled', 125),
            metadata: {
              scheduledRun: {
                createdAt: now,
                kind: 'delayed_start',
                runAt: now,
                updatedAt: now,
                userMessageId: 'turn',
              },
            },
          },
          callback(now),
          callback(expired),
          row('too-soon', 9),
          row('legacy', 10),
        ]),
      },
    });
    await sweep();
    expect(recover.mock.calls.flat().sort()).toEqual([expired, 'legacy'].sort());
  });

  it('requires both the client heartbeat and topic update to have expired', async () => {
    const client = (id: string, age: number, heartbeatAt: string) => ({
      ...row(id, age),
      metadata: { clientRun: { heartbeatAt, id } },
    });
    const stale = new Date(Date.now() - 5 * 60_000).toISOString();
    const recover = vi.spyOn(topicService, 'recoverStaleRun').mockResolvedValue(null);
    useChatStore.setState({
      topicDataMap: {
        [key]: page([
          client('new', 4, stale),
          client('invalid', 60, 'invalid'),
          client('live', 60, new Date().toISOString()),
          client('expired', 5, stale),
        ]),
      },
    });
    await sweep();
    expect(recover).toHaveBeenCalledExactlyOnceWith('expired');
  });

  it.each([4, 56])('remembers a newer heartbeat over a %i-minute-old cached copy', async (age) => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const topic = row('other-tab-' + age);
    const lease = (heartbeatAt: string) => ({
      ...topic,
      metadata: { clientRun: { heartbeatAt, id: 'same-run' } },
    });
    const recover = vi.spyOn(topicService, 'recoverStaleRun').mockResolvedValue(null);
    useChatStore.setState({
      topicDataMap: { [key]: page([lease(new Date(now - age * 60_000).toISOString())]) },
    });
    vi.mocked(topicService.queryTopics).mockResolvedValue([lease(new Date(now).toISOString())]);
    await get().cleanupStaleRunningTopics();
    clock.mockReturnValue(now + 2 * 60_000);
    await sweep();
    expect(recover).not.toHaveBeenCalled();
    clock.mockReturnValue(now + 5 * 60_000);
    await sweep();
    expect(recover).toHaveBeenCalledExactlyOnceWith(topic.id);
  });

  it('backs off after a null result until the topic changes or the cooldown expires', async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const topic = row('cooldown');
    const recover = vi.spyOn(topicService, 'recoverStaleRun').mockResolvedValue(null);
    useChatStore.setState({ topicDataMap: { [key]: page([topic]) } });
    await sweep();
    clock.mockReturnValue(now + 2 * 60_000);
    await sweep();
    expect(recover).toHaveBeenCalledTimes(1);

    useChatStore.setState({ topicDataMap: { [key]: page([row(topic.id)]) } });
    await sweep();
    expect(recover).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(now + 12 * 60_000);
    await sweep();
    expect(recover).toHaveBeenCalledTimes(3);
  });

  it('keeps a pending run if a check fails, then mirrors a remote unread result on retry', async () => {
    const topic = row('remote');
    useChatStore.setState({ topicDataMap: { [key]: page([topic]) } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(topicService, 'recoverStaleRun')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ recovered: false, status: 'unread' });
    expect(await sweep()).toBe(0);
    expect(get().topicDataMap[key].items[0].status).toBe('running');
    await sweep();
    expect(get().topicDataMap[key].items[0].status).toBe('unread');
  });

  it('does not settle a new run that started during the request or overlap sweeps', async () => {
    const topic = row('restarted');
    useChatStore.setState({ topicDataMap: { [key]: page([topic]) } });
    const recover = vi.spyOn(topicService, 'recoverStaleRun').mockImplementation(async () => {
      get().startOperation({ context: { agentId, topicId: topic.id }, type: 'execAgentRuntime' });
      return { recovered: true, status: 'active' };
    });
    const first = sweep();
    expect(await sweep()).toBe(0);
    await first;
    expect(recover).toHaveBeenCalledTimes(1);
    expect(get().topicDataMap[key].items[0].status).toBe('running');
  });
});
