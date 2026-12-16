import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { AGENT_SHARE_VISITOR_TOPIC_LIST_LIMIT } from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ConstVersion from '@/const/version';
import { shareChatService } from '@/services/shareChat';

import type { GatewayConnection } from '../transports/gateway/gateway';
import { GatewayActionImpl } from '../transports/gateway/gateway';
import { QUIET_RUN_CHECK_MS } from '../transports/gateway/quietRunWatch';

vi.mock('@/services/aiAgent', () => ({
  aiAgentService: {
    execAgentTask: vi.fn(),
    getOperationStatus: vi.fn(),
    interruptTask: vi.fn(),
    refreshGatewayToken: vi.fn(),
  },
}));

vi.mock('@/services/shareChat', () => ({
  shareChatService: { getTopics: vi.fn(), interruptTask: vi.fn(), refreshGatewayToken: vi.fn() },
}));

vi.mock('@/services/message', () => ({
  messageService: { getMessages: vi.fn().mockResolvedValue([]) },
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

vi.mock('@/store/user', () => ({ useUserStore: { getState: vi.fn(() => mockUserState) } }));

vi.mock('@/store/user/selectors', () => ({
  settingsSelectors: { defaultAgentConfig: () => ({ chatConfig: {} }) },
  toolInterventionSelectors: { allowList: () => [], approvalMode: () => 'manual' },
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

const createMockClient = () => {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    emitEvent(event: string, ...args: any[]) {
      listeners.get(event)?.forEach((listener) => listener(...args));
    },
    on: vi.fn((event: string, listener: (...args: any[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener);
    }),
    reconnect: vi.fn(async () => {}),
    sendToolResult: vi.fn(() => true),
    updateToken: vi.fn(),
  };
};

const connect = (onSilentEnd: () => boolean | Promise<boolean>) => {
  const state: Record<string, any> = { gatewayConnections: {} };
  const set = vi.fn((updater: any) => {
    Object.assign(state, typeof updater === 'function' ? updater(state) : updater);
  });
  const action = new GatewayActionImpl(
    set as any,
    vi.fn(() => state as any),
    undefined,
  );
  const client = createMockClient();
  action.createClient = vi.fn(() => client as unknown as GatewayConnection['client']);
  const onEvent = vi.fn();
  const onSessionComplete = vi.fn();
  const silentEnd = vi.fn(onSilentEnd);

  action.connectToGateway({
    gatewayUrl: 'https://gateway.test.com',
    onEvent,
    onSessionComplete,
    onSilentEnd: silentEnd,
    operationId: 'op-1',
    token: 'test-token',
    topicId: 'topic-1',
  });
  client.emitEvent('status_changed', 'connected');

  return { action, client, onEvent, onSessionComplete, silentEnd, state };
};

const chunk = (): AgentStreamEvent => ({
  data: { chunkType: 'text', content: 'hi' },
  operationId: 'op-1',
  stepIndex: 0,
  timestamp: Date.now(),
  type: 'stream_chunk',
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

// lobehub#24202: the run finished on the server, but its `agent_runtime_end`
// never reached a socket that stayed open. No loss signal fired, so the silent-end
// reconcile never ran and the topic showed "Task is running on the server" until a
// full reload.
describe('quiet socket without a terminal frame', () => {
  it('retires the run once the server proves it ended', async () => {
    const { client, onEvent, onSessionComplete, silentEnd, state } = connect(() => true);

    await vi.advanceTimersByTimeAsync(QUIET_RUN_CHECK_MS - 1);
    expect(silentEnd).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(silentEnd).toHaveBeenCalledOnce();
    expect(onSessionComplete).toHaveBeenCalledWith(
      expect.objectContaining({ succeeded: false, terminalReceived: false }),
    );
    // The DB is the complete record of the missed end.
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ data: { reason: 'silent_end' }, type: 'notify_update' }),
    );
    expect(client.disconnect).toHaveBeenCalled();
    expect(state.gatewayConnections['op-1']).toBeUndefined();

    // Retired: no further reads.
    await vi.advanceTimersByTimeAsync(QUIET_RUN_CHECK_MS * 3);
    expect(silentEnd).toHaveBeenCalledOnce();
  });

  it('keeps waiting, and re-checks, while the server still runs it', async () => {
    const { client, onSessionComplete, silentEnd } = connect(() => false);

    await vi.advanceTimersByTimeAsync(QUIET_RUN_CHECK_MS);
    expect(silentEnd).toHaveBeenCalledTimes(1);
    expect(onSessionComplete).not.toHaveBeenCalled();
    expect(client.disconnect).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(QUIET_RUN_CHECK_MS);
    expect(silentEnd).toHaveBeenCalledTimes(2);
  });

  it('does not read the server while events keep arriving', async () => {
    const { client, silentEnd } = connect(() => false);

    for (let i = 0; i < 5; i += 1) {
      await vi.advanceTimersByTimeAsync(QUIET_RUN_CHECK_MS - 1000);
      client.emitEvent('agent_event', chunk());
    }
    expect(silentEnd).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(QUIET_RUN_CHECK_MS);
    expect(silentEnd).toHaveBeenCalledOnce();
  });

  it('stops once the terminal frame arrived', async () => {
    const { client, silentEnd } = connect(() => true);

    client.emitEvent('agent_event', {
      data: { reason: 'done' },
      operationId: 'op-1',
      stepIndex: 0,
      timestamp: Date.now(),
      type: 'agent_runtime_end',
    } satisfies AgentStreamEvent);

    await vi.advanceTimersByTimeAsync(QUIET_RUN_CHECK_MS * 3);
    expect(silentEnd).not.toHaveBeenCalled();
  });

  it('stops once the connection is handed to another transport', async () => {
    const { action, silentEnd } = connect(() => true);

    action.disconnectFromGateway('op-1');

    await vi.advanceTimersByTimeAsync(QUIET_RUN_CHECK_MS * 3);
    // The teardown's own `disconnected` reconcile is the existing path; the quiet
    // check never reads for a connection the store no longer tracks.
    expect(silentEnd).not.toHaveBeenCalled();
  });
});

/** A share visitor's tab reconnected to its run; returns the run's silent-end check. */
const reconnectShareRun = async () => {
  let onSilentEnd: (() => boolean | Promise<boolean>) | undefined;
  const state: Record<string, any> = { gatewayConnections: {}, messagesMap: {}, topicDataMap: {} };
  const get = vi.fn(() => ({
    ...state,
    associateMessageWithOperation: vi.fn(),
    completeOperation: vi.fn(),
    connectToGateway: vi.fn((params: any) => {
      onSilentEnd = params.onSilentEnd;
    }),
    internal_dispatchTopic: vi.fn(),
    onOperationCancel: vi.fn(),
    startOperation: vi.fn(() => ({ operationId: 'gw-op-share' })),
    updateTopicStatus: vi.fn(),
  })) as any;
  (globalThis as any).window = {
    global_serverConfigStore: {
      getState: () => ({ serverConfig: { agentGatewayUrl: 'https://gateway.test.com' } }),
    },
  };
  vi.mocked(shareChatService.refreshGatewayToken).mockResolvedValue({ token: 't' } as any);

  await new GatewayActionImpl(vi.fn() as any, get, undefined).reconnectToGatewayOperation({
    agentId: 'agent-1',
    agentShareId: 'share-1',
    assistantMessageId: 'ast-1',
    heteroType: null,
    operationId: 'server-op-1',
    topicId: 'topic-1',
  });
  delete (globalThis as any).window;
  return () => onSilentEnd!();
};

const otherTopics = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `topic-other-${i}` }));

// The quiet check makes this read reachable on a live socket, so a wrong "over"
// would cut off a run that is still streaming.
describe('share visitor silent-end read', () => {
  it('does not take a topic missing from a full list page as the end', async () => {
    const readSilentEnd = await reconnectShareRun();
    vi.mocked(shareChatService.getTopics).mockResolvedValue(
      otherTopics(AGENT_SHARE_VISITOR_TOPIC_LIST_LIMIT) as never,
    );

    await expect(readSilentEnd()).resolves.toBe(false);
  });

  it('takes a topic missing from a short list as the end', async () => {
    const readSilentEnd = await reconnectShareRun();
    vi.mocked(shareChatService.getTopics).mockResolvedValue(otherTopics(3) as never);

    await expect(readSilentEnd()).resolves.toBe(true);
  });

  it('reads the topic marker when the topic is listed', async () => {
    const readSilentEnd = await reconnectShareRun();
    const listed = (runningOperation?: object) => [
      ...otherTopics(AGENT_SHARE_VISITOR_TOPIC_LIST_LIMIT - 1),
      { id: 'topic-1', runningOperation },
    ];

    vi.mocked(shareChatService.getTopics).mockResolvedValueOnce(
      listed({ operationId: 'server-op-1' }) as never,
    );
    await expect(readSilentEnd()).resolves.toBe(false);

    vi.mocked(shareChatService.getTopics).mockResolvedValueOnce(listed() as never);
    await expect(readSilentEnd()).resolves.toBe(true);
  });
});
