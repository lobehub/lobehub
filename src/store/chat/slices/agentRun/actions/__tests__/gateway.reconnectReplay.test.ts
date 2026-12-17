import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { LOADING_FLAT } from '@lobechat/const';
import type { UIChatMessage } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ConstVersion from '@/const/version';
import { aiAgentService, type ExecAgentResult } from '@/services/aiAgent';
import { messageService } from '@/services/message';
import { shareChatService } from '@/services/shareChat';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { GatewayActionImpl } from '../transports/gateway/gateway';

vi.mock('../transports/gateway/serverSteerQueue', () => ({
  reclaimServerQueuedMessages: vi.fn().mockResolvedValue(undefined),
  restoreServerQueuedMessages: vi.fn(),
  withdrawQueuedMessage: vi.fn(),
}));

vi.mock('@/services/aiAgent', () => ({
  aiAgentService: { execAgentTask: vi.fn(), interruptTask: vi.fn(), refreshGatewayToken: vi.fn() },
}));

vi.mock('@/services/shareChat', () => ({
  shareChatService: {
    execAgentTask: vi.fn(),
    interruptTask: vi.fn(),
    refreshGatewayToken: vi.fn(),
  },
}));

vi.mock('@/services/message', () => ({
  messageService: {
    getMessages: vi.fn().mockResolvedValue([]),
    updateMessageError: vi.fn().mockResolvedValue({ success: true }),
  },
}));

vi.mock('@/services/topic', () => ({
  topicService: {
    getTopicDetail: vi.fn().mockResolvedValue(null),
    settleRunningOperation: vi.fn().mockResolvedValue(undefined),
    updateTopicMetadata: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@/store/file/store', () => ({
  getFileStoreState: () => ({ moveChatComposerAttachments: vi.fn() }),
}));

const mockUserState = vi.hoisted(() => ({
  profile: { id: 'user-1' },
  workspaceUserPreference: { agentDeviceOverrides: {} as Record<string, any> },
}));

vi.mock('@/store/user', () => ({
  getUserStoreState: vi.fn(() => mockUserState),
  useUserStore: { getState: vi.fn(() => mockUserState) },
}));

vi.mock('@/store/user/selectors', () => ({
  settingsSelectors: { defaultAgentConfig: () => ({ chatConfig: {} }) },
  toolInterventionSelectors: { allowList: () => [], approvalMode: () => 'manual' },
  userGeneralSettingsSelectors: { telemetry: () => false },
  userProfileSelectors: { userId: (state: typeof mockUserState) => state.profile.id },
}));

vi.mock('@/const/version', async (importOriginal) => ({
  ...(await importOriginal<typeof ConstVersion>()),
  isDesktop: false,
}));

vi.mock('@/services/electron/gatewayConnection', () => ({
  gatewayConnectionService: { getDeviceInfo: vi.fn() },
}));

vi.mock('@/store/agent', () => ({
  getAgentStoreState: () => ({ activeAgentId: undefined, agentMap: {} }),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgencyConfigById: () => () => undefined,
    getAgentById: () => () => undefined,
  },
  agentSelectors: { currentAgentWorkingDirectory: () => () => undefined },
  chatConfigByIdSelectors: {
    getChatConfigById: () => () => ({}),
    isChatModeById: () => () => false,
    isLocalSystemEnabledById: () => () => false,
  },
}));

vi.mock('@/store/chat/utils/desktopNotification', () => ({
  notifyDesktopAgentFailed: vi.fn().mockResolvedValue(undefined),
  notifyDesktopAgentFinished: vi.fn().mockResolvedValue(undefined),
  notifyDesktopHumanApprovalRequired: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/store/chat/slices/agentRun/actions/lifecycle/agentSignalBridge', () => ({
  emitClientAgentSignalSourceEvent: vi.fn().mockResolvedValue(undefined),
}));

beforeEach(() => {
  (globalThis as any).window = {
    global_serverConfigStore: {
      getState: () => ({ serverConfig: { agentGatewayUrl: 'https://gateway.test.com' } }),
    },
  };
});

afterEach(() => {
  vi.clearAllMocks();
  delete (globalThis as any).window;
});

const context = { agentId: 'agent-1', scope: 'main', threadId: null, topicId: 'topic-1' };
const key = messageMapKey(context as any);

const user = { content: 'Find the release date', id: 'usr-1', role: 'user' } as UIChatMessage;

let eventSeq = 0;
const event = (type: AgentStreamEvent['type'], data?: unknown): AgentStreamEvent => ({
  data,
  id: String((eventSeq += 1)),
  operationId: 'server-op',
  stepIndex: 0,
  timestamp: Date.now(),
  type,
});

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 10));
};

/**
 * A ChatStore stand-in whose message buckets follow every write the transport
 * and its event handler make, so assertions read what the conversation shows.
 */
const createConversationStore = () => {
  let opSeq = 0;
  const state: Record<string, any> = {
    activeAgentId: 'agent-1',
    dbMessagesMap: {},
    gatewayConnections: {},
    gatewayFeed: {},
    messagesMap: {},
    operations: {},
    operationsByContext: {},
    topicDataMap: {},
  };
  const set = vi.fn((updater: any) => {
    Object.assign(state, typeof updater === 'function' ? updater(state) : updater);
  });
  const updateMessage = (id: string, value: Partial<UIChatMessage>) => {
    for (const [bucket, messages] of Object.entries(state.dbMessagesMap)) {
      state.dbMessagesMap[bucket] = (messages as UIChatMessage[]).map((message) =>
        message.id === id ? { ...message, ...value } : message,
      );
    }
  };
  const actions = {
    associateMessageWithOperation: vi.fn(),
    completeOperation: vi.fn((id: string) => {
      const op = state.operations[id];
      if (op && op.status !== 'cancelled') op.status = 'completed';
    }),
    connectToGateway: vi.fn(),
    drainQueuedMessages: vi.fn(() => []),
    failOperation: vi.fn(),
    getOperationAbortSignal: vi.fn((id: string) => state.operations[id]?.abortController.signal),
    internal_dispatchMessage: vi.fn((action: any) => {
      if (action.type === 'updateMessage') updateMessage(action.id, action.value);
      if (action.type === 'createMessage')
        state.dbMessagesMap[key] = [
          ...(state.dbMessagesMap[key] ?? []),
          { id: action.id, ...action.value },
        ];
    }),
    internal_dispatchTopic: vi.fn(),
    internal_replaceTopicId: vi.fn(),
    internal_toggleToolCallingStreaming: vi.fn(),
    markTopicUnread: vi.fn(),
    moveQueuedMessages: vi.fn(),
    moveVoiceMessages: vi.fn(),
    onOperationCancel: vi.fn(),
    refreshTopic: vi.fn().mockResolvedValue(undefined),
    refreshTopicDetail: vi.fn().mockResolvedValue(undefined),
    replaceMessages: vi.fn((messages: UIChatMessage[], params: { context: any }) => {
      state.dbMessagesMap[messageMapKey(params.context)] = messages;
    }),
    startOperation: vi.fn((params: any) => {
      const operationId = `local-op-${(opSeq += 1)}`;
      state.operations[operationId] = {
        abortController: new AbortController(),
        context: params.context,
        id: operationId,
        metadata: { startTime: Date.now(), ...params.metadata },
        status: 'running',
        type: params.type,
      };
      return { abortController: new AbortController(), operationId };
    }),
    switchTopic: vi.fn(),
    updateOperationMetadata: vi.fn((id: string, metadata: Record<string, unknown>) => {
      const op = state.operations[id];
      if (op) op.metadata = { ...op.metadata, ...metadata };
    }),
    updateTopicStatus: vi.fn().mockResolvedValue(undefined),
  };
  const get = vi.fn(() => Object.assign(state, actions)) as any;
  return { get, set, state };
};

/**
 * A page reload in the middle of a server run: the page has loaded the
 * persisted rows, `useGatewayReconnect` reattaches with `resumeOnConnect` and
 * no `lastEventId`, and the gateway replays whatever its per-operation buffer
 * still holds. The Cloud op DO keeps at most 1000 events (trimmed to the last
 * 500) in memory, and hibernation wipes the buffer, so on a long reasoning run
 * the replay starts in the middle of a step, without that step's `stream_start`.
 */
const reloadAndReconnect = async (persisted: UIChatMessage[], markerAssistantId: string) => {
  const { get, set, state } = createConversationStore();
  state.dbMessagesMap[key] = persisted;
  vi.mocked(messageService.getMessages).mockResolvedValue(persisted);
  vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValue({ token: 'fresh' } as any);

  const action = new GatewayActionImpl(set as any, get, undefined);
  await action.reconnectToGatewayOperation({
    agentId: 'agent-1',
    assistantMessageId: markerAssistantId,
    heteroType: null,
    operationId: 'server-op',
    topicId: 'topic-1',
  });

  expect(state.connectToGateway).toHaveBeenCalledTimes(1);
  const [{ onEvent, resumeOnConnect, lastEventId }] = state.connectToGateway.mock.calls[0];
  // The reconnect asks for a full replay: it has no cursor after a reload.
  expect(resumeOnConnect).toBe(true);
  expect(lastEventId).toBeUndefined();

  const shown = (id: string) =>
    (state.dbMessagesMap[key] as UIChatMessage[]).find((message) => message.id === id);
  return { action, onEvent: onEvent as (event: AgentStreamEvent) => void, shown, state };
};

describe('reattaching to a server run whose stream buffer no longer starts at the step', () => {
  // ROOT CAUSE (#24202, "the rendered reply is swallowed and regenerated"):
  //
  // A native server run keeps `runningOperation.assistantMessageId` on the
  // FIRST step's message for the whole run (only hetero runs move it per
  // step), and a reconnect handler starts with empty text accumulators. When
  // the replay lost the current step's `stream_start`, its plain deltas are
  // applied as `'' + delta` to whatever message the handler starts on.
  //
  // Before: the first step's finished reply was replaced by the next step's
  // text tail; a single-step reply showed a fragment with its start missing.
  // After: deltas with no known base are not rendered; the persisted rows stay
  // until the next `stream_start` or the terminal snapshot brings the text.
  it("keeps the first step's reply when the replay carries a later step's chunks", async () => {
    const stepOne = {
      content: 'Let me look that up.',
      id: 'ast-1',
      parentId: 'usr-1',
      role: 'assistant',
      tools: [{ apiName: 'search', id: 'call-1', identifier: 'web', type: 'default' }],
    } as unknown as UIChatMessage;
    const toolResult = {
      content: '{"date":"2026-12-01"}',
      id: 'tool-1',
      parentId: 'ast-1',
      role: 'tool',
      tool_call_id: 'call-1',
    } as UIChatMessage;
    const stepTwo = {
      content: LOADING_FLAT,
      id: 'ast-2',
      parentId: 'tool-1',
      role: 'assistant',
    } as UIChatMessage;

    const { onEvent, shown } = await reloadAndReconnect(
      [user, stepOne, toolResult, stepTwo],
      'ast-1',
    );

    // Replay of a trimmed buffer: the tail of step 2, no `stream_start`.
    onEvent(event('stream_chunk', { chunkType: 'reasoning', reasoning: 'so the answer is' }));
    onEvent(event('stream_chunk', { chunkType: 'text', content: 'It ships on' }));
    onEvent(event('stream_chunk', { chunkType: 'text', content: ' December 1.' }));
    await flush();

    expect(shown('ast-1')?.content).toBe('Let me look that up.');
    expect(shown('ast-1')?.reasoning).toBeUndefined();
  });

  it('does not show a reply fragment whose start the replay no longer has', async () => {
    const inProgress = {
      content: LOADING_FLAT,
      id: 'ast-1',
      parentId: 'usr-1',
      role: 'assistant',
    } as UIChatMessage;

    const { onEvent, shown } = await reloadAndReconnect([user, inProgress], 'ast-1');

    onEvent(event('stream_chunk', { chunkType: 'text', content: 'five, six.' }));
    await flush();

    expect(shown('ast-1')?.content).toBe(LOADING_FLAT);
  });

  it('streams again from the next stream_start once the replay reaches live output', async () => {
    const stepOne = {
      content: 'Let me look that up.',
      id: 'ast-1',
      parentId: 'usr-1',
      role: 'assistant',
    } as UIChatMessage;
    const stepTwo = {
      content: LOADING_FLAT,
      id: 'ast-2',
      parentId: 'ast-1',
      role: 'assistant',
    } as UIChatMessage;

    const { onEvent, shown } = await reloadAndReconnect([user, stepOne, stepTwo], 'ast-1');

    onEvent(event('stream_chunk', { chunkType: 'text', content: 'tail of step two' }));
    onEvent(
      event('stream_start', {
        assistantMessage: { id: 'ast-3', parentId: 'ast-2', role: 'assistant' },
      }),
    );
    onEvent(event('stream_chunk', { chunkType: 'text', content: 'Step three' }));
    onEvent(event('stream_chunk', { chunkType: 'text', content: ' streams live.' }));
    await flush();

    expect(shown('ast-1')?.content).toBe('Let me look that up.');
    expect(shown('ast-3')?.content).toBe('Step three streams live.');
  });

  // A replay that still starts at the run's first event is complete: it is
  // applied as before and rebuilds the same text.
  it('rebuilds the reply from a replay that still holds the stream_start', async () => {
    const inProgress = {
      content: LOADING_FLAT,
      id: 'ast-1',
      parentId: 'usr-1',
      role: 'assistant',
    } as UIChatMessage;

    const { onEvent, shown } = await reloadAndReconnect([user, inProgress], 'ast-1');

    onEvent(event('step_start', {}));
    onEvent(
      event('stream_start', {
        assistantMessage: { id: 'ast-1', parentId: 'usr-1', role: 'assistant' },
      }),
    );
    onEvent(event('stream_chunk', { chunkType: 'text', content: 'One, two,' }));
    onEvent(event('stream_chunk', { chunkType: 'text', content: ' three.' }));
    await flush();

    expect(shown('ast-1')?.content).toBe('One, two, three.');
  });
});

const serverResult: ExecAgentResult = {
  agentId: 'agent-1',
  assistantMessageId: 'ast-1',
  autoStarted: true,
  createdAt: new Date().toISOString(),
  message: 'ok',
  operationId: 'server-op',
  status: 'created',
  success: true,
  timestamp: new Date().toISOString(),
  token: 'test-token',
  topicId: 'topic-1',
  userMessageId: 'usr-1',
};

describe('an in-step provider retry on a Gateway run', () => {
  // `callLlm` retries a failed provider attempt inside the same step (up to
  // 6 attempts) on the same assistant message and announces each retry with
  // `stream_retry`; the next attempt streams its reply from the start as plain
  // deltas. The Gateway handler ignored `stream_retry`, so the new attempt was
  // appended to the failed attempt's partial text.
  //
  // Before: "Partial answer cut offThe full answer."
  // After: the retry starts the reply over, as the server does, and the
  // operation shows the retry while it waits.
  it("starts the reply over instead of appending to the failed attempt's text", async () => {
    const { get, set, state } = createConversationStore();
    const placeholder = {
      content: LOADING_FLAT,
      id: 'ast-1',
      parentId: 'usr-1',
      role: 'assistant',
    } as UIChatMessage;
    state.dbMessagesMap[key] = [user, placeholder];
    vi.mocked(messageService.getMessages).mockResolvedValue([user, placeholder]);
    vi.mocked(aiAgentService.execAgentTask).mockResolvedValue(serverResult);

    const action = new GatewayActionImpl(set as any, get, undefined);
    await action.executeGatewayAgent({ context: context as any, message: 'Find the release date' });
    const [{ onEvent, localOperationId }] = state.connectToGateway.mock.calls.at(-1);

    onEvent(event('step_start', {}));
    onEvent(
      event('stream_start', {
        assistantMessage: { id: 'ast-1', parentId: 'usr-1', role: 'assistant' },
      }),
    );
    onEvent(event('stream_chunk', { chunkType: 'reasoning', reasoning: 'Thinking A' }));
    onEvent(event('stream_chunk', { chunkType: 'text', content: 'Partial answer cut off' }));
    await flush();
    onEvent(
      event('stream_retry', {
        attempt: 2,
        delayMs: 1000,
        errorType: 'ProviderBizError',
        kind: 'retry',
        maxAttempts: 6,
      }),
    );
    await flush();
    const retryShown = state.operations[localOperationId].metadata.streamRetry;

    onEvent(event('stream_chunk', { chunkType: 'reasoning', reasoning: 'Thinking B' }));
    onEvent(event('stream_chunk', { chunkType: 'text', content: 'The full answer.' }));
    await flush();

    const reply = (state.dbMessagesMap[key] as UIChatMessage[]).find((m) => m.id === 'ast-1');
    expect(reply?.content).toBe('The full answer.');
    expect(reply?.reasoning?.content).toBe('Thinking B');
    expect(retryShown).toEqual({
      attempt: 2,
      delayMs: 1000,
      error: 'ProviderBizError',
      maxAttempts: 6,
    });
    expect(state.operations[localOperationId].metadata.streamRetry).toBeUndefined();
  });
});

describe('a topic read after a confirmed Stop', () => {
  // `interruptTask` aborts the native run's provider call, but the server only
  // clears `topic.metadata.runningOperation` when the run settles (a step
  // boundary; minutes for a run whose first step never executed). The client
  // clears its local marker at once, so any topic-detail read in between
  // (focus, the run-watch poll) re-installs the server's marker, and
  // `useGatewayReconnect` reattached with a full replay.
  //
  // Before: the stopped reply "started thinking again" (a new local op and a
  // replayed stream). After: this tab does not reattach to a run it stopped.
  it('does not reattach to the run this tab stopped', async () => {
    const { get, set, state } = createConversationStore();
    const placeholder = {
      content: LOADING_FLAT,
      id: 'ast-1',
      parentId: 'usr-1',
      role: 'assistant',
    } as UIChatMessage;
    state.dbMessagesMap[key] = [user, placeholder];
    vi.mocked(messageService.getMessages).mockResolvedValue([user, placeholder]);
    vi.mocked(aiAgentService.execAgentTask).mockResolvedValue(serverResult);
    vi.mocked(aiAgentService.interruptTask).mockResolvedValue({
      operationId: 'server-op',
      success: true,
    });
    vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValue({ token: 'fresh' } as any);

    const action = new GatewayActionImpl(set as any, get, undefined);
    await action.executeGatewayAgent({ context: context as any, message: 'Find the release date' });
    const [{ onEvent }] = state.connectToGateway.mock.calls.at(-1);
    const [localOpId, onCancel] = state.onOperationCancel.mock.calls.at(-1);

    onEvent(
      event('stream_start', {
        assistantMessage: { id: 'ast-1', parentId: 'usr-1', role: 'assistant' },
      }),
    );
    onEvent(event('stream_chunk', { chunkType: 'reasoning', reasoning: 'Thinking' }));
    await flush();

    // Stop: the local op is cancelled and the server confirms the interrupt.
    state.operations[localOpId].status = 'cancelled';
    await onCancel();

    // A topic read re-installed the still-present server marker.
    await action.reconnectToGatewayOperation({
      agentId: 'agent-1',
      assistantMessageId: 'ast-1',
      heteroType: null,
      operationId: 'server-op',
      topicId: 'topic-1',
    });

    expect(state.connectToGateway).toHaveBeenCalledTimes(1);
    const runOps = Object.values(state.operations).filter(
      (op: any) => op.type === 'execServerAgentRuntime',
    );
    expect(runOps).toHaveLength(1);
    expect(runOps.filter((op: any) => op.status === 'running')).toHaveLength(0);
  });

  it('still reattaches when the Stop was not confirmed', async () => {
    const { get, set, state } = createConversationStore();
    state.dbMessagesMap[key] = [user];
    vi.mocked(messageService.getMessages).mockResolvedValue([user]);
    vi.mocked(aiAgentService.execAgentTask).mockResolvedValue(serverResult);
    vi.mocked(aiAgentService.interruptTask).mockResolvedValue({
      operationId: 'server-op',
      success: false,
    });
    vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValue({ token: 'fresh' } as any);

    const action = new GatewayActionImpl(set as any, get, undefined);
    await action.executeGatewayAgent({ context: context as any, message: 'Find the release date' });
    const [localOpId, onCancel] = state.onOperationCancel.mock.calls.at(-1);

    state.operations[localOpId].status = 'cancelled';
    await expect(onCancel()).rejects.toThrow('cancellation unconfirmed');
    state.gatewayConnections = {};

    await action.reconnectToGatewayOperation({
      agentId: 'agent-1',
      assistantMessageId: 'ast-1',
      heteroType: null,
      operationId: 'server-op',
      topicId: 'topic-1',
    });

    expect(state.connectToGateway).toHaveBeenCalledTimes(2);
  });
});

describe('a provider retry reaching a reattached handler', () => {
  const stepOne = {
    content: 'Let me look that up.',
    id: 'ast-1',
    parentId: 'usr-1',
    role: 'assistant',
  } as UIChatMessage;
  const stepTwo = {
    content: LOADING_FLAT,
    id: 'ast-2',
    parentId: 'ast-1',
    role: 'assistant',
  } as UIChatMessage;

  // The retry restarts the attempt from an empty reply, so a retry that names
  // its message is a complete base even when the replay lost `stream_start`.
  it('streams the retried attempt onto the message the retry names', async () => {
    const { onEvent, shown } = await reloadAndReconnect([user, stepOne, stepTwo], 'ast-1');

    onEvent(event('stream_chunk', { chunkType: 'text', content: 'tail of step two' }));
    onEvent(
      event('stream_retry', {
        assistantMessageId: 'ast-2',
        attempt: 2,
        delayMs: 1000,
        maxAttempts: 6,
      }),
    );
    onEvent(event('stream_chunk', { chunkType: 'text', content: 'Fresh attempt' }));
    onEvent(event('stream_chunk', { chunkType: 'text', content: ' streams live.' }));
    await flush();

    expect(shown('ast-1')?.content).toBe('Let me look that up.');
    expect(shown('ast-2')?.content).toBe('Fresh attempt streams live.');
  });

  // An older server sends no message id: the handler cannot tell which step
  // restarts, so it keeps holding the deltas back rather than guess.
  it('keeps holding back deltas when the retry names no message', async () => {
    const { onEvent, shown } = await reloadAndReconnect([user, stepOne, stepTwo], 'ast-1');

    onEvent(event('stream_retry', { attempt: 2, delayMs: 1000, maxAttempts: 6 }));
    onEvent(event('stream_chunk', { chunkType: 'text', content: 'Fresh attempt' }));
    await flush();

    expect(shown('ast-1')?.content).toBe('Let me look that up.');
    expect(shown('ast-2')?.content).toBe(LOADING_FLAT);
  });
});

describe('remembering a confirmed Stop on every cancel path', () => {
  const reconnectParams = (agentShareId?: string) => ({
    agentId: 'agent-1',
    ...(agentShareId && { agentShareId }),
    assistantMessageId: 'ast-1',
    heteroType: null,
    operationId: 'server-op',
    topicId: 'topic-1',
  });

  // Stop pressed while `execAgentTask` is still resolving: the interrupt is
  // confirmed on the late path and the topic settles without a socket.
  it('does not reattach after a Stop confirmed while the send was resolving', async () => {
    const { get, set, state } = createConversationStore();
    state.dbMessagesMap[key] = [user];
    vi.mocked(messageService.getMessages).mockResolvedValue([user]);
    vi.mocked(aiAgentService.interruptTask).mockResolvedValue({
      operationId: 'server-op',
      success: true,
    });
    vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValue({ token: 'fresh' } as any);

    const action = new GatewayActionImpl(set as any, get, undefined);
    const { operationId: parentOperationId } = get().startOperation({
      context,
      type: 'sendMessage',
    });
    vi.mocked(aiAgentService.execAgentTask).mockImplementation(async () => {
      state.operations[parentOperationId].abortController.abort();
      return serverResult;
    });

    await action.executeGatewayAgent({
      context: context as any,
      message: 'Find the release date',
      parentOperationId,
    });
    await flush();
    expect(aiAgentService.interruptTask).toHaveBeenCalled();
    expect(state.connectToGateway).not.toHaveBeenCalled();

    await action.reconnectToGatewayOperation(reconnectParams());

    expect(state.connectToGateway).not.toHaveBeenCalled();
  });

  it.each([
    ['confirmed', { success: true }, 0],
    ['unconfirmed', { success: false }, 1],
  ])('share visitor Stop after a reattach (%s)', async (_label, interruptResult, reattachCount) => {
    const { get, set, state } = createConversationStore();
    state.dbMessagesMap[key] = [user];
    vi.mocked(shareChatService.refreshGatewayToken).mockResolvedValue({ token: 'fresh' } as any);
    vi.mocked(shareChatService.interruptTask).mockResolvedValue({
      operationId: 'server-op',
      ...interruptResult,
    } as any);

    const action = new GatewayActionImpl(set as any, get, undefined);
    await action.reconnectToGatewayOperation(reconnectParams('share-1'));
    expect(state.connectToGateway).toHaveBeenCalledTimes(1);
    const [localOpId, onCancel] = state.onOperationCancel.mock.calls.at(-1);

    state.operations[localOpId].status = 'cancelled';
    await onCancel();
    expect(shareChatService.interruptTask).toHaveBeenCalledWith('share-1', 'topic-1', 'server-op');
    state.gatewayConnections = {};

    await action.reconnectToGatewayOperation(reconnectParams('share-1'));

    expect(state.connectToGateway).toHaveBeenCalledTimes(1 + reattachCount);
  });

  it('does not reattach after a share visitor Stop confirmed on the sending tab', async () => {
    const { get, set, state } = createConversationStore();
    state.dbMessagesMap[key] = [user];
    vi.mocked(messageService.getMessages).mockResolvedValue([user]);
    vi.mocked(shareChatService.execAgentTask).mockResolvedValue(serverResult as any);
    vi.mocked(shareChatService.refreshGatewayToken).mockResolvedValue({ token: 'fresh' } as any);
    vi.mocked(shareChatService.interruptTask).mockResolvedValue({
      operationId: 'server-op',
      success: true,
    } as any);

    const action = new GatewayActionImpl(set as any, get, undefined);
    await action.executeGatewayAgent({
      context: { ...context, agentShareId: 'share-1' } as any,
      message: 'Find the release date',
    });
    expect(state.connectToGateway).toHaveBeenCalledTimes(1);
    const [localOpId, onCancel] = state.onOperationCancel.mock.calls.at(-1);

    state.operations[localOpId].status = 'cancelled';
    await onCancel();
    state.gatewayConnections = {};

    await action.reconnectToGatewayOperation(reconnectParams('share-1'));

    expect(state.connectToGateway).toHaveBeenCalledTimes(1);
  });
});
