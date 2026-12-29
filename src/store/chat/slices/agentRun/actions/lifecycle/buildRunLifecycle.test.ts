import type { ConversationContext } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatStore } from '@/store/chat/store';
import { getHomeStoreState } from '@/store/home';

import { messageMapKey } from '../../../../utils/messageMapKey';
import { topicMapKey } from '../../../../utils/topicMapKey';
import type { AgentRuntimeType } from '../dispatch/agentDispatcher';
import { buildRunLifecycle } from './buildRunLifecycle';
import type { RunCompleteEvent, RunTerminalStatus, UserMessagePersistedEvent } from './types';

const createDefaultTopicMap = () => ({
  [topicMapKey({ agentId: 'a1' })]: {
    items: [{ id: 't1', title: 'defaultTitle' }],
    total: 1,
  },
});

const agentSignalBridgeMock = vi.hoisted(() => ({
  emitClientAgentSignalSourceEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/store/chat/slices/agentRun/actions/lifecycle/agentSignalBridge', () => ({
  emitClientAgentSignalSourceEvent: agentSignalBridgeMock.emitClientAgentSignalSourceEvent,
}));

const desktopNotificationMock = vi.hoisted(() => ({
  notifyDesktopAgentCompleted: vi.fn().mockResolvedValue(undefined),
  notifyDesktopAgentFailed: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/store/chat/utils/desktopNotification', () => ({
  notifyDesktopAgentCompleted: desktopNotificationMock.notifyDesktopAgentCompleted,
  notifyDesktopAgentFailed: desktopNotificationMock.notifyDesktopAgentFailed,
}));

// Force the desktop branch of afterRunComplete on (isDesktop is false in the
// test env). Only afterRunComplete reads isDesktop, and it early-returns for
// sub_agent runs before the check, so this is inert for every other test.
vi.mock('@lobechat/const', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isDesktop: true };
});

const OP = 'op1';
const CONTEXT: ConversationContext = {
  agentId: 'a1',
  topicId: 't1',
  workspaceSlug: 'team',
} as ConversationContext;

const makeStore = (afterCompletionCallbacks?: Array<() => void>) => {
  const store = {
    activeAgentId: 'a1',
    activeGroupId: undefined,
    activeTopicId: 't1',
    completeOperation: vi.fn(),
    dbMessagesMap: {},
    drainQueuedMessages: vi.fn<ChatStore['drainQueuedMessages']>(() => []),
    queuedMessages: {} as Record<string, unknown[]>,
    failOperation: vi.fn(),
    internal_updateTopic: vi.fn(),
    markTopicUnread: vi.fn(),
    messagesMap: {},
    operationsByContext: { [messageMapKey(CONTEXT)]: [OP] },
    operations: {
      [OP]: {
        id: OP,
        context: CONTEXT,
        metadata: afterCompletionCallbacks ? { runtimeHooks: { afterCompletionCallbacks } } : {},
        status: 'running',
      },
    },
    refreshTopic: vi.fn(async () => {}),
    sendMessage: vi.fn().mockResolvedValue(undefined),
    summaryTopicTitle: vi.fn().mockResolvedValue(undefined),
    // topicDataMap / messagesMap reads default to empty (no topic, no messages).
    topicDataMap: {},
    updateOperationMetadata: vi.fn(),
    updateTopicStatus: vi.fn(async () => {}),
  };
  return { get: (() => store) as unknown as () => ChatStore, store };
};

const lifecycle = (
  runtimeType: AgentRuntimeType,
  get: () => ChatStore,
  runScope: 'sub_agent' | 'top_level' = 'top_level',
) =>
  buildRunLifecycle(get, {
    context: CONTEXT,
    parentMessageId: 'u1',
    parentMessageType: 'user',
    runId: OP,
    runScope,
    runtimeType,
  });

const completeEvent = (
  runtimeType: AgentRuntimeType,
  fields: Partial<RunCompleteEvent>,
): RunCompleteEvent => ({
  context: CONTEXT,
  operationId: OP,
  runId: OP,
  runScope: 'top_level',
  runtimeType,
  ...fields,
});

beforeEach(() => {
  agentSignalBridgeMock.emitClientAgentSignalSourceEvent.mockClear();
  desktopNotificationMock.notifyDesktopAgentCompleted.mockClear();
});

describe('buildRunLifecycle.completeRun — transport-driven disposition', () => {
  it('client `runtimeStatus: done` completes the op, marks unread, and emits client.runtime.complete', async () => {
    const { get, store } = makeStore();
    await lifecycle('client', get).completeRun(completeEvent('client', { runtimeStatus: 'done' }));

    expect(store.completeOperation).toHaveBeenCalledWith(OP);
    expect(store.markTopicUnread).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'a1', topicId: 't1' }),
    );
    expect(store.failOperation).not.toHaveBeenCalled();
    expect(agentSignalBridgeMock.emitClientAgentSignalSourceEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ operationId: OP, status: 'completed' }),
        sourceType: 'client.runtime.complete',
      }),
    );
  });

  it('summarizes an audio-first topic before returning a queued follow-up', async () => {
    const { get, store } = makeStore();
    const messages = [
      {
        audioList: [{ alt: 'voice.webm', id: 'audio-1', url: 'https://example.com/voice.webm' }],
        content: '',
        id: 'u1',
        role: 'user',
      },
      { content: 'The recording asks how to list files.', id: 'a1', role: 'assistant' },
    ];
    store.drainQueuedMessages = vi.fn(() => [{ content: 'follow up', id: 'q1' } as any]);
    store.queuedMessages = { [messageMapKey(CONTEXT)]: [{ content: 'follow up', id: 'q1' }] };
    store.messagesMap = { [messageMapKey(CONTEXT)]: messages } as any;
    store.topicDataMap = createDefaultTopicMap() as any;

    const { requeued } = await lifecycle('client', get).completeRun(
      completeEvent('client', { runtimeStatus: 'done' }),
    );

    expect(requeued).toBe(true);
    expect(store.summaryTopicTitle).toHaveBeenCalledWith('t1', messages);
  });

  it.each<[RunTerminalStatus, 'completeOperation' | 'failOperation']>([
    ['completed', 'completeOperation'],
    ['failed', 'failOperation'],
  ])(
    'gateway normalized `status: %s` drives the same op completion WITHOUT emitting client.runtime.complete',
    async (status, completer) => {
      const { get, store } = makeStore();
      await lifecycle('gateway', get).completeRun(completeEvent('gateway', { status }));

      expect(store[completer]).toHaveBeenCalledWith(
        OP,
        ...(completer === 'failOperation' ? [expect.anything()] : []),
      );
      // The client-only signal must NOT fire for gateway.
      expect(agentSignalBridgeMock.emitClientAgentSignalSourceEvent).not.toHaveBeenCalled();
    },
  );

  it('gateway `status: cancelled` completes the op (cancel reaches this boundary still running) but does NOT fail it or emit', async () => {
    const { get, store } = makeStore();
    await lifecycle('gateway', get).completeRun(completeEvent('gateway', { status: 'cancelled' }));

    // Unlike the client (whose cancel path completes the op out of band),
    // gateway/hetero reach completeRun with the op still `running`, so cancelled
    // must move it to terminal here. No markUnread, no failOperation, no signal.
    expect(store.completeOperation).toHaveBeenCalledWith(OP);
    // Settled as `completed`, yet nothing drains its queue: say so.
    expect(store.updateOperationMetadata).toHaveBeenCalledWith(OP, {
      endedWithoutCompletion: true,
    });
    expect(store.markTopicUnread).not.toHaveBeenCalled();
    expect(store.failOperation).not.toHaveBeenCalled();
    expect(agentSignalBridgeMock.emitClientAgentSignalSourceEvent).not.toHaveBeenCalled();
  });

  it('client `runtimeStatus: interrupted` does NOT complete the op (cancel already moved it out of band)', async () => {
    const { get, store } = makeStore();
    await lifecycle('client', get).completeRun(
      completeEvent('client', { runtimeStatus: 'interrupted' }),
    );

    expect(store.completeOperation).not.toHaveBeenCalled();
    expect(store.failOperation).not.toHaveBeenCalled();
  });

  it('runs afterCompletion callbacks on every terminal regardless of transport', async () => {
    const cb = vi.fn();
    const { get } = makeStore([cb]);
    await lifecycle('hetero', get).completeRun(completeEvent('hetero', { status: 'completed' }));

    expect(cb).toHaveBeenCalledTimes(1);
  });
});

// The client transport persists `status: 'running'` at run start; without a
// terminal reset for the topic the user is viewing, both the sidebar spinner and
// the home "running" card would stay stuck after the reply finished (the
// `markTopicUnread` reset early-returns on the active topic). Mirrors gateway's
// onSessionComplete `viewing || !succeeded → 'active'` rule.
describe('buildRunLifecycle.completeRun — client resets a viewed topic out of `running`', () => {
  it('client success while VIEWING the topic force-resets its status to `active`', async () => {
    const { get, store } = makeStore(); // activeTopicId === 't1' (viewing)
    await lifecycle('client', get).completeRun(completeEvent('client', { runtimeStatus: 'done' }));

    expect(store.updateTopicStatus).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'a1', status: 'active', topicId: 't1' }),
    );
  });

  it('does not reset a viewed topic after a newer client run starts', async () => {
    const { get, store } = makeStore();
    Object.assign(store.operations, {
      op2: {
        context: CONTEXT,
        id: 'op2',
        metadata: {},
        status: 'running',
        type: 'execAgentRuntime',
      },
    });

    await lifecycle('client', get).completeRun(completeEvent('client', { runtimeStatus: 'done' }));

    expect(store.updateTopicStatus).not.toHaveBeenCalled();
  });

  it('client success on a VIEWED group topic routes the reset to the group bucket (scope: group)', async () => {
    // A group run's start-write passes scope: 'group'; the reset must too, or the
    // optimistic patch derives `group_agent` and misses the visible group row.
    const { get, store } = makeStore();
    const groupContext = {
      agentId: 'a1',
      groupId: 'g1',
      scope: 'group',
      topicId: 't1',
    } as ConversationContext;
    await buildRunLifecycle(get, {
      context: groupContext,
      parentMessageId: 'u1',
      parentMessageType: 'user',
      runId: OP,
      runScope: 'top_level',
      runtimeType: 'client',
    }).completeRun({
      context: groupContext,
      operationId: OP,
      runId: OP,
      runScope: 'top_level',
      runtimeStatus: 'done',
      runtimeType: 'client',
    });

    expect(store.updateTopicStatus).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'group', status: 'active', topicId: 't1' }),
    );
  });

  it('client success while NOT viewing leaves the reset to markTopicUnread (no `active` write)', async () => {
    const { get, store } = makeStore();
    store.activeTopicId = 'other-topic';
    await lifecycle('client', get).completeRun(completeEvent('client', { runtimeStatus: 'done' }));

    expect(store.markTopicUnread).toHaveBeenCalled();
    expect(store.updateTopicStatus).not.toHaveBeenCalled();
  });

  it('client failure resets the topic to `active` even when not viewing (error is never left `running`)', async () => {
    const { get, store } = makeStore();
    store.activeTopicId = 'other-topic';
    await lifecycle('client', get).completeRun(completeEvent('client', { runtimeStatus: 'error' }));

    expect(store.failOperation).toHaveBeenCalled();
    expect(store.updateTopicStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'active', topicId: 't1' }),
    );
  });

  it('gateway success while viewing does NOT reset via the shared lifecycle (gateway owns its own reset)', async () => {
    const { get, store } = makeStore();
    await lifecycle('gateway', get).completeRun(completeEvent('gateway', { status: 'completed' }));

    expect(store.updateTopicStatus).not.toHaveBeenCalled();
  });

  it('a client sub_agent success does NOT reset the shared topic (sub-agents never wrote `running`)', async () => {
    const { get, store } = makeStore();
    await lifecycle('client', get, 'sub_agent').completeRun(
      completeEvent('client', { runScope: 'sub_agent', runtimeStatus: 'done' }),
    );

    expect(store.updateTopicStatus).not.toHaveBeenCalled();
  });
});

describe('buildRunLifecycle — sub-agent runs skip top-level effects', () => {
  it('a sub_agent success completes the op but does NOT drain the parent input queue', async () => {
    const { get, store } = makeStore();
    // Even with a queued follow-up present, a nested sub-agent completion must
    // NOT drain it — the queue belongs to the parent run.
    store.drainQueuedMessages = vi.fn(() => [{ content: 'queued', id: 'q1' } as any]);

    const { requeued } = await lifecycle('gateway', get, 'sub_agent').completeRun(
      completeEvent('gateway', { runScope: 'sub_agent', status: 'completed' }),
    );

    expect(requeued).toBe(false);
    expect(store.drainQueuedMessages).not.toHaveBeenCalled();
    // The op still completes so its loading clears.
    expect(store.completeOperation).toHaveBeenCalledWith(OP);
  });

  it('a top_level success with an empty queue completes without requeueing (contrast probe)', async () => {
    const { get, store } = makeStore();

    const { requeued } = await lifecycle('gateway', get, 'top_level').completeRun(
      completeEvent('gateway', { status: 'completed' }),
    );

    expect(requeued).toBe(false);
    expect(store.completeOperation).toHaveBeenCalledWith(OP);
  });

  it('keeps the queue in place until the drained send takes it', async () => {
    vi.useFakeTimers();
    try {
      const { get, store } = makeStore();
      const sendMessage = vi.fn(async () => {});
      (store as any).sendMessage = sendMessage;
      const queued = {
        content: 'queued',
        createdAt: 1,
        id: 'q1',
        interruptMode: 'soft',
        metadata: { scope: 'x' },
      } as any;
      store.queuedMessages = { [messageMapKey(CONTEXT)]: [queued] };
      store.drainQueuedMessages = vi.fn(() => [queued]);

      const { requeued } = await lifecycle('gateway', get, 'top_level').completeRun(
        completeEvent('gateway', { status: 'completed' }),
      );

      expect(requeued).toBe(true);
      expect(store.completeOperation).toHaveBeenCalledWith(OP);
      expect(store.drainQueuedMessages).not.toHaveBeenCalled();

      await vi.runAllTimersAsync();

      expect(store.drainQueuedMessages).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'queued',
          // A drained follow-up opens a fresh turn: its metadata keeps what
          // was queued, unmarked.
          metadata: { scope: 'x' },
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('afterRunComplete is a no-op for a sub_agent run (no notification)', async () => {
    const { get } = makeStore();
    // Resolves without touching the desktop notification path (early return on
    // runScope === 'sub_agent', before the isDesktop / dynamic-import branch).
    await expect(
      lifecycle('gateway', get, 'sub_agent').afterRunComplete(
        completeEvent('gateway', { runScope: 'sub_agent', status: 'completed' }),
      ),
    ).resolves.toBeUndefined();
    expect(desktopNotificationMock.notifyDesktopAgentCompleted).not.toHaveBeenCalled();
  });
});

describe('buildRunLifecycle.afterRunComplete — failed run notification', () => {
  beforeEach(() => vi.clearAllMocks());

  const error = { message: 'boom', type: 'AgentRuntimeError' as const };

  it('announces a failed run with its error instead of a completion', async () => {
    const { get } = makeStore();
    await lifecycle('gateway', get).afterRunComplete(
      completeEvent('gateway', { notification: { error }, status: 'failed' }),
    );

    expect(desktopNotificationMock.notifyDesktopAgentFailed).toHaveBeenCalledWith(get, {
      context: { agentId: 'a1', groupId: undefined, topicId: 't1', workspaceSlug: 'team' },
      error,
    });
    expect(desktopNotificationMock.notifyDesktopAgentCompleted).not.toHaveBeenCalled();
  });

  it('stays silent for a failed run the transport did not ask to announce', async () => {
    const { get } = makeStore();
    await lifecycle('client', get).afterRunComplete(
      completeEvent('client', { runtimeStatus: 'error' }),
    );

    expect(desktopNotificationMock.notifyDesktopAgentFailed).not.toHaveBeenCalled();
    expect(desktopNotificationMock.notifyDesktopAgentCompleted).not.toHaveBeenCalled();
  });
});

describe('buildRunLifecycle.afterRunComplete — one notification per server operation', () => {
  const RECONNECT_OP = 'op-reconnect';

  // A hetero run's in-stream end reaches the primary handler before heteroFinish
  // clears the marker, so a reconnect can attach under a new local operation and
  // see the same server run end again.
  const makeAttachedStore = (serverOperationId: string) => {
    const { get, store } = makeStore();
    const operations = store.operations as Record<string, any>;
    operations[OP].metadata = { serverOperationId };
    operations[RECONNECT_OP] = { ...operations[OP], id: RECONNECT_OP };
    return get;
  };

  beforeEach(() => {
    desktopNotificationMock.notifyDesktopAgentCompleted.mockClear();
    desktopNotificationMock.notifyDesktopAgentFailed.mockClear();
  });

  it('announces a completion once when a reconnect handler ends the same server run', async () => {
    const get = makeAttachedStore('server-op-completed');
    const notification = { content: 'done' };

    await lifecycle('gateway', get).afterRunComplete(
      completeEvent('gateway', { notification, status: 'completed' }),
    );
    await lifecycle('gateway', get).afterRunComplete(
      completeEvent('gateway', { notification, operationId: RECONNECT_OP, status: 'completed' }),
    );

    expect(desktopNotificationMock.notifyDesktopAgentCompleted).toHaveBeenCalledTimes(1);
  });

  it('announces a failure once when a reconnect handler ends the same server run', async () => {
    const get = makeAttachedStore('server-op-failed');
    const notification = { error: { message: 'boom' } as any };

    await lifecycle('gateway', get).afterRunComplete(
      completeEvent('gateway', { notification, status: 'failed' }),
    );
    await lifecycle('gateway', get).afterRunComplete(
      completeEvent('gateway', { notification, operationId: RECONNECT_OP, status: 'failed' }),
    );

    expect(desktopNotificationMock.notifyDesktopAgentFailed).toHaveBeenCalledTimes(1);
  });

  it('still announces each distinct server run', async () => {
    const notification = { content: 'done' };

    await lifecycle('gateway', makeAttachedStore('server-op-first')).afterRunComplete(
      completeEvent('gateway', { notification, status: 'completed' }),
    );
    await lifecycle('gateway', makeAttachedStore('server-op-second')).afterRunComplete(
      completeEvent('gateway', { notification, status: 'completed' }),
    );

    expect(desktopNotificationMock.notifyDesktopAgentCompleted).toHaveBeenCalledTimes(2);
  });
});

describe('buildRunLifecycle.afterRunComplete — client desktop notification body', () => {
  const KEY = messageMapKey(CONTEXT);
  // parentMessageId for the run under test is 'u1' (see `lifecycle` helper), so
  // the assistant this run produced is the child of 'u1'.
  const thisTurnAssistant = {
    content: 'second turn reply',
    id: 'a-this',
    parentId: 'u1',
    role: 'assistant',
  } as any;
  const prevTurnAssistant = {
    content: 'first turn reply',
    id: 'a-prev',
    parentId: 'u-prev',
    role: 'assistant',
  } as any;

  it('anchors the body to THIS run reply even when messagesMap still ends on the previous turn', async () => {
    const { get, store } = makeStore();
    // messagesMap lags: its last assistant is the PREVIOUS turn. The current
    // run's assistant has only settled into dbMessagesMap so far.
    store.messagesMap = { [KEY]: [prevTurnAssistant] } as any;
    store.dbMessagesMap = { [KEY]: [prevTurnAssistant, thisTurnAssistant] } as any;

    await lifecycle('client', get).afterRunComplete(
      completeEvent('client', { runtimeStatus: 'done' }),
    );

    expect(desktopNotificationMock.notifyDesktopAgentCompleted).toHaveBeenCalledTimes(1);
    expect(desktopNotificationMock.notifyDesktopAgentCompleted).toHaveBeenCalledWith(
      get,
      expect.objectContaining({
        content: 'second turn reply',
        context: expect.objectContaining({ workspaceSlug: 'team' }),
      }),
    );
  });

  it('uses this run reply when it is present in messagesMap (linear happy path)', async () => {
    const { get, store } = makeStore();
    store.messagesMap = { [KEY]: [prevTurnAssistant, thisTurnAssistant] } as any;

    await lifecycle('client', get).afterRunComplete(
      completeEvent('client', { runtimeStatus: 'done' }),
    );

    expect(desktopNotificationMock.notifyDesktopAgentCompleted).toHaveBeenCalledWith(
      get,
      expect.objectContaining({ content: 'second turn reply' }),
    );
  });

  it('suppresses the notification while this run assistant is still tool-calling', async () => {
    const { get, store } = makeStore();
    store.messagesMap = {
      [KEY]: [{ ...thisTurnAssistant, content: 'partial', tools: [{ id: 'tool-1' }] }],
    } as any;

    await lifecycle('client', get).afterRunComplete(
      completeEvent('client', { runtimeStatus: 'done' }),
    );

    expect(desktopNotificationMock.notifyDesktopAgentCompleted).not.toHaveBeenCalled();
  });

  it('summarizes an untitled topic after its audio-only first message receives a reply', async () => {
    const { get, store } = makeStore();
    const voiceMessage = {
      audioList: [{ alt: 'voice.webm', id: 'audio-1', url: 'https://example.com/voice.webm' }],
      content: '',
      id: 'u1',
      role: 'user',
    } as any;
    const messages = [voiceMessage, thisTurnAssistant];
    store.messagesMap = { [KEY]: messages } as any;
    store.topicDataMap = createDefaultTopicMap() as any;

    await lifecycle('client', get).afterRunComplete(
      completeEvent('client', { runtimeStatus: 'done' }),
    );

    expect(store.summaryTopicTitle).toHaveBeenCalledWith('t1', messages);
  });

  it('summarizes an audio-first topic when the reply is grouped around a media tool call', async () => {
    const { get, store } = makeStore();
    const messages = [
      {
        audioList: [{ alt: 'voice.webm', id: 'audio-1', url: 'https://example.com/voice.webm' }],
        content: '',
        id: 'u1',
        role: 'user',
      },
      {
        children: [
          {
            content: 'Analyzing the recording.',
            id: 'assistant-tool',
            tools: [{ apiName: 'analyzeMedia', id: 'tool-1' }],
          },
          { content: 'The recording asks how to list files.', id: 'assistant-answer' },
        ],
        content: '',
        id: 'assistant-group',
        role: 'assistantGroup',
      },
    ];
    store.messagesMap = { [KEY]: messages } as any;
    store.topicDataMap = createDefaultTopicMap() as any;

    await lifecycle('client', get).afterRunComplete(
      completeEvent('client', { runtimeStatus: 'done' }),
    );

    expect(store.summaryTopicTitle).toHaveBeenCalledWith('t1', messages);
  });

  it.each(['error', 'interrupted'] as const)(
    'does not summarize partial audio replies when the client run ends as %s',
    async (runtimeStatus) => {
      const { get, store } = makeStore();
      store.messagesMap = {
        [KEY]: [
          {
            audioList: [
              { alt: 'voice.webm', id: 'audio-1', url: 'https://example.com/voice.webm' },
            ],
            content: '',
            id: 'u1',
            role: 'user',
          },
          { ...thisTurnAssistant, content: 'Partial reply' },
        ],
      } as any;
      store.topicDataMap = createDefaultTopicMap() as any;

      await lifecycle('client', get).afterRunComplete(completeEvent('client', { runtimeStatus }));

      expect(store.summaryTopicTitle).not.toHaveBeenCalled();
      expect(desktopNotificationMock.notifyDesktopAgentCompleted).not.toHaveBeenCalled();
    },
  );

  it('does not re-summarize a text-first topic after the reply completes', async () => {
    const { get, store } = makeStore();
    store.messagesMap = {
      [KEY]: [{ content: 'hello', id: 'u1', role: 'user' }, thisTurnAssistant],
    } as any;
    store.topicDataMap = createDefaultTopicMap() as any;

    await lifecycle('client', get).afterRunComplete(
      completeEvent('client', { runtimeStatus: 'done' }),
    );

    expect(store.summaryTopicTitle).not.toHaveBeenCalled();
  });
});

describe('buildRunLifecycle.afterUserMessagePersisted — topic title (all runtimes)', () => {
  const persistedEvent = (
    runtimeType: AgentRuntimeType,
    runScope: 'sub_agent' | 'top_level',
    fields: Partial<UserMessagePersistedEvent>,
  ): UserMessagePersistedEvent => ({
    context: CONTEXT,
    isCreateNewTopic: true,
    operationId: OP,
    runId: OP,
    runScope,
    runtimeType,
    topicId: 't1',
    ...fields,
  });

  it('tells Recent about every top-level message, not about nested runs', async () => {
    const touch = vi.spyOn(getHomeStoreState(), 'touchRecentTopic').mockResolvedValue();
    const { get } = makeStore();

    await lifecycle('gateway', get, 'sub_agent').afterUserMessagePersisted(
      persistedEvent('gateway', 'sub_agent', { messages: [] }),
    );
    expect(touch).not.toHaveBeenCalled();

    await lifecycle('gateway', get, 'top_level').afterUserMessagePersisted(
      persistedEvent('gateway', 'top_level', { isCreateNewTopic: false, topicId: 't1' }),
    );
    expect(touch).toHaveBeenCalledExactlyOnceWith('t1');
    touch.mockRestore();
  });

  it('new topic (top_level) summarizes the title with the caller-provided messages', async () => {
    const { get, store } = makeStore();
    const messages = [{ content: 'hello there', id: 'm1', role: 'user' } as any];

    await lifecycle('gateway', get, 'top_level').afterUserMessagePersisted(
      persistedEvent('gateway', 'top_level', { isCreateNewTopic: true, messages, topicId: 't1' }),
    );

    expect(store.summaryTopicTitle).toHaveBeenCalledWith('t1', messages);
  });

  it('dev-slice title update does not clear the client runtime loading owner', async () => {
    const previous = process.env.NEXT_PUBLIC_DEV_DISABLE_AUTO_TOPIC;
    process.env.NEXT_PUBLIC_DEV_DISABLE_AUTO_TOPIC = '1';

    try {
      const { get, store } = makeStore();
      const messages = [
        { content: '阅读下面的材料，根据要求写作。', id: 'm1', role: 'user' } as any,
      ];

      await lifecycle('client', get, 'top_level').afterUserMessagePersisted(
        persistedEvent('client', 'top_level', {
          isCreateNewTopic: true,
          messages,
          topicId: 't1',
        }),
      );

      expect(store.internal_updateTopic).toHaveBeenCalledWith('t1', {
        title: '阅读下面的材料，根据要求写作。',
      });
      expect(store.summaryTopicTitle).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) {
        delete process.env.NEXT_PUBLIC_DEV_DISABLE_AUTO_TOPIC;
      } else {
        process.env.NEXT_PUBLIC_DEV_DISABLE_AUTO_TOPIC = previous;
      }
    }
  });

  it('dev-slice title leaves inline image references out', async () => {
    const previous = process.env.NEXT_PUBLIC_DEV_DISABLE_AUTO_TOPIC;
    process.env.NEXT_PUBLIC_DEV_DISABLE_AUTO_TOPIC = '1';

    try {
      const { get, store } = makeStore();
      const messages = [
        { content: '[Image #1] [Image #1] dup test', id: 'm1', role: 'user' } as any,
      ];

      await lifecycle('client', get, 'top_level').afterUserMessagePersisted(
        persistedEvent('client', 'top_level', { isCreateNewTopic: true, messages, topicId: 't1' }),
      );

      expect(store.internal_updateTopic).toHaveBeenCalledWith('t1', { title: 'dup test' });
    } finally {
      if (previous === undefined) {
        delete process.env.NEXT_PUBLIC_DEV_DISABLE_AUTO_TOPIC;
      } else {
        process.env.NEXT_PUBLIC_DEV_DISABLE_AUTO_TOPIC = previous;
      }
    }
  });

  it('loads the topic first when it is absent from the store (gateway fire-and-forget refreshTopic race)', async () => {
    const { get, store } = makeStore(); // topicMaps empty → getTopicById returns undefined
    const messages = [{ content: 'hi', id: 'm1', role: 'user' } as any];

    await lifecycle('gateway', get, 'top_level').afterUserMessagePersisted(
      persistedEvent('gateway', 'top_level', { isCreateNewTopic: true, messages, topicId: 't1' }),
    );

    // The new gateway topic isn't in the store yet → refreshTopic is awaited
    // before summarizing so summaryTopicTitle doesn't bail on a missing topic.
    expect(store.refreshTopic).toHaveBeenCalled();
    expect(store.summaryTopicTitle).toHaveBeenCalledWith('t1', messages);
  });

  it('new topic (gateway, no caller messages) reads the store under the EVENT topicId, not the stale send-time context', async () => {
    // Regression (#16289 follow-up): the adapter is built with the send-time
    // `operationContext`, whose topicId is still null for a brand-new topic.
    // Gateway/hetero omit `event.messages` and persist the conversation under
    // the REAL topicId (carried on `event.context`). Reading the store with the
    // stale adapter context lands on an empty bucket, so the model summarizes
    // nothing and emits a degenerate "空对话标题" title.
    const { get, store } = makeStore();
    const storedMessages = [{ content: 'hello there', id: 'm1', role: 'user' } as any];
    // Send-time context: new topic not created yet, so no topicId.
    const sendContext = { agentId: 'a1', workspaceSlug: 'team' } as ConversationContext;
    // Event context: the freshly-created topic id the messages were persisted under.
    const eventContext = {
      agentId: 'a1',
      topicId: 't1',
      workspaceSlug: 'team',
    } as ConversationContext;
    store.messagesMap = { [messageMapKey(eventContext)]: storedMessages };

    const runLifecycle = buildRunLifecycle(get, {
      context: sendContext,
      parentMessageId: 'u1',
      parentMessageType: 'user',
      runId: OP,
      runScope: 'top_level',
      runtimeType: 'gateway',
    });

    await runLifecycle.afterUserMessagePersisted({
      context: eventContext,
      isCreateNewTopic: true,
      operationId: OP,
      runId: OP,
      runScope: 'top_level',
      runtimeType: 'gateway',
      topicId: 't1',
    });

    expect(store.summaryTopicTitle).toHaveBeenCalledWith('t1', storedMessages);
  });

  it('does NOT title for a sub_agent run', async () => {
    const { get, store } = makeStore();

    await lifecycle('client', get, 'sub_agent').afterUserMessagePersisted(
      persistedEvent('client', 'sub_agent', {
        isCreateNewTopic: true,
        messages: [{ content: 'x', id: 'm1', role: 'user' } as any],
      }),
    );

    expect(store.summaryTopicTitle).not.toHaveBeenCalled();
  });

  it('does nothing when no topicId is resolved', async () => {
    const { get, store } = makeStore();

    await lifecycle('hetero', get, 'top_level').afterUserMessagePersisted(
      persistedEvent('hetero', 'top_level', { isCreateNewTopic: true, topicId: undefined }),
    );

    expect(store.summaryTopicTitle).not.toHaveBeenCalled();
  });
});

describe('buildRunLifecycle.onRunResumed — park → resume broadcast seam', () => {
  const resumedEvent = (runtimeType: AgentRuntimeType, runScope: 'sub_agent' | 'top_level') => ({
    context: CONTEXT,
    operationId: OP,
    resumedOperationId: 'op2',
    runId: OP,
    runScope,
    runtimeType,
  });

  it.each<AgentRuntimeType>(['client', 'gateway', 'hetero'])(
    'is behavior-neutral for %s: fires NO terminal side effects and emits no completion signal',
    async (runtimeType) => {
      const { get, store } = makeStore();

      await expect(
        lifecycle(runtimeType, get).onRunResumed(resumedEvent(runtimeType, 'top_level')),
      ).resolves.toBeUndefined();

      // The run is continuing, not completing — none of the terminal mutations
      // (op completion / unread / queue drain) nor the completion signal may fire.
      expect(store.completeOperation).not.toHaveBeenCalled();
      expect(store.failOperation).not.toHaveBeenCalled();
      expect(store.markTopicUnread).not.toHaveBeenCalled();
      expect(store.drainQueuedMessages).not.toHaveBeenCalled();
      expect(agentSignalBridgeMock.emitClientAgentSignalSourceEvent).not.toHaveBeenCalled();
    },
  );

  it('is a no-op for a sub_agent resume (top-level only, like the other run-scoped hooks)', async () => {
    const { get, store } = makeStore();

    await expect(
      lifecycle('client', get, 'sub_agent').onRunResumed(resumedEvent('client', 'sub_agent')),
    ).resolves.toBeUndefined();

    expect(store.completeOperation).not.toHaveBeenCalled();
    expect(agentSignalBridgeMock.emitClientAgentSignalSourceEvent).not.toHaveBeenCalled();
  });
});
