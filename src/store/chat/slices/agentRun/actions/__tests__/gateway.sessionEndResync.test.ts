import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as ConstVersion from '@/const/version';

import type { GatewayConnection } from '../transports/gateway/gateway';
import { GatewayActionImpl } from '../transports/gateway/gateway';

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

const connect = () => {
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
  const calls: string[] = [];
  const onEvent = vi.fn((event: AgentStreamEvent) => calls.push(event.type));
  const onSessionComplete = vi.fn(() => calls.push('session_complete'));

  action.connectToGateway({
    gatewayUrl: 'https://gateway.test.com',
    onEvent,
    onSessionComplete,
    operationId: 'op-1',
    token: 'test-token',
    topicId: 'topic-1',
  });

  return { calls, client, onEvent, onSessionComplete };
};

const agentEvent = (type: string, data: Record<string, unknown>): AgentStreamEvent => ({
  data,
  operationId: 'op-1',
  stepIndex: 0,
  timestamp: Date.now(),
  type: type as AgentStreamEvent['type'],
});

afterEach(() => {
  vi.clearAllMocks();
});

// A session that ends without this op's terminal frame (a terminal resume status
// after a reconnect, a raw session_complete) never reached the path that applies
// the run's final messages. A hetero run whose text snapshots were missed while
// the socket was away kept showing a truncated answer next to the finished run
// until a reload. The run is over: re-read the DB first.
describe('session end without a terminal frame', () => {
  it('re-reads the DB before completing the session', () => {
    const { calls, client, onEvent, onSessionComplete } = connect();

    client.emitEvent(
      'agent_event',
      agentEvent('stream_chunk', { chunkType: 'text', content: 'partial answer' }),
    );
    client.emitEvent('session_complete', { source: 'resume_status', status: 'completed' });

    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { reason: 'session_complete' },
        operationId: 'op-1',
        type: 'notify_update',
      }),
    );
    expect(calls).toEqual(['stream_chunk', 'notify_update', 'session_complete']);
    expect(onSessionComplete).toHaveBeenCalledWith(
      expect.objectContaining({ terminalReceived: false }),
    );
  });

  it('does not re-read the DB when the terminal frame already settled the run', () => {
    const { client, onEvent } = connect();

    client.emitEvent('agent_event', agentEvent('agent_runtime_end', { reason: 'success' }));
    client.emitEvent('session_complete', { source: 'raw_session_complete' });

    expect(onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'notify_update' }));
  });
});
