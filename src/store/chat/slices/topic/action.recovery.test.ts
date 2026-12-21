import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { topicService } from '@/services/topic';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import { getHomeStoreState } from '@/store/home';
import { type ChatTopic } from '@/types/topic';

import { useChatStore } from '../../store';
import { topicSelectors } from './selectors';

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
