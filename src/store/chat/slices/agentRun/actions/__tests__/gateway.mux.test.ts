import type { GatewayMuxClient, OperationClient } from '@lobechat/agent-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ConstVersion from '@/const/version';
import { realtimeHub } from '@/libs/realtime';
import { aiAgentService } from '@/services/aiAgent';
import { messageService } from '@/services/message';
import * as serverConfigStore from '@/store/serverConfig';

import { GatewayActionImpl } from '../transports/gateway/gateway';
import { getGatewayMux, resetGatewayMuxRegistry } from '../transports/gateway/muxRegistry';

vi.mock('@/services/aiAgent', () => ({
  aiAgentService: {
    execAgentTask: vi.fn(),
    interruptTask: vi.fn(),
    listQueuedFollowUps: vi.fn().mockResolvedValue([]),
    refreshGatewayToken: vi.fn(),
  },
}));

vi.mock('@/services/gatewayToken', () => ({ issueGatewayUserToken: vi.fn() }));

vi.mock('@/services/shareChat', () => ({
  shareChatService: {
    execAgentTask: vi.fn(),
    interruptTask: vi.fn(),
    issueGatewayUserToken: vi.fn(),
    refreshGatewayToken: vi.fn(),
  },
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

/** The deployment capability the transport requires. */
const mockServer = vi.hoisted(() => ({ agentGatewayProtocol: 2 as 1 | 2 }));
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
  agentSelectors: {
    currentAgentWorkingDirectory: () => () => undefined,
    getAgentConfigById: () => () => undefined,
  },
  chatConfigByIdSelectors: {
    getChatConfigById: () => () => ({}),
    isChatModeById: () => () => false,
    isLocalSystemEnabledById: () => () => false,
  },
}));

vi.mock('@/store/chat', () => ({
  useChatStore: { getState: () => ({ topicDataMap: {}, topicDetailMap: {} }) },
}));

// ─── Fakes ───

type Emitter = { emit: (event: string, ...args: any[]) => void };

function createListenerBag() {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const on = vi.fn((event: string, listener: (...args: any[]) => void) => {
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    set.add(listener);
    return () => set!.delete(listener);
  });
  const emit = (event: string, ...args: any[]) => {
    listeners.get(event)?.forEach((listener) => listener(...args));
  };
  return { emit, on };
}

/** v1-shaped client the injected `createClient` seam returns (flag off). */
function createMockV1Client() {
  const { emit, on } = createListenerBag();
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    emit,
    on,
    reconnect: vi.fn(async () => {}),
    sendToolResult: vi.fn(() => true),
    updateToken: vi.fn(),
  };
}

/** Adapter-shaped client the injected `createMuxClient` seam returns (flag on). */
function createMockOperationClient(): OperationClient & Emitter {
  const { emit, on } = createListenerBag();
  return {
    connect: vi.fn(),
    connectionStatus: 'disconnected',
    disconnect: vi.fn(),
    emit,
    lastEventId: '',
    on: on as OperationClient['on'],
    reconnect: vi.fn(async () => {}),
    sendToolResult: vi.fn(() => true),
    updateToken: vi.fn(),
  };
}

function createFakeMux(): GatewayMuxClient & Emitter {
  const { emit, on } = createListenerBag();
  return {
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(),
    emit,
    on,
    status: 'disconnected',
    subscribe: vi.fn(),
    takePendingToolResults: vi.fn(() => []),
  } as unknown as GatewayMuxClient & Emitter;
}

const GATEWAY_URL = 'https://gateway.test.com';
const GO_GATEWAY_URL = 'https://go.test.com';

function createTestAction(overrides: Record<string, any> = {}) {
  const state: Record<string, any> = {
    gatewayConnections: {},
    gatewayFeed: {},
    operations: {},
    operationsByContext: {},
  };
  const set = vi.fn((updater: any) => {
    if (typeof updater === 'function') Object.assign(state, updater(state));
    else Object.assign(state, updater);
  });
  const get = vi.fn(() => ({ ...state, ...overrides })) as any;
  const action = new GatewayActionImpl(set as any, get, undefined);

  const v1Client = createMockV1Client();
  action.createClient = vi.fn(() => v1Client);
  const muxClient = createMockOperationClient();
  action.createMuxClient = vi.fn(() => muxClient);
  const mux = createFakeMux();
  action.resolveGatewayMux = vi.fn(() => mux);

  return { action, get, mux, muxClient, set, state, v1Client };
}

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('GatewayActionImpl (multiplexed gateway transport)', () => {
  beforeEach(() => {
    mockServer.agentGatewayProtocol = 2;
    (globalThis as any).window = {
      global_serverConfigStore: {
        getState: () => ({
          serverConfig: {
            agentGatewayProtocol: mockServer.agentGatewayProtocol,
            agentGatewayUrl: GATEWAY_URL,
            enableGatewayMode: true,
          },
        }),
      },
    };
    // The conversation read resolves Gateway mode from this store too.
    vi.spyOn(serverConfigStore, 'getServerConfigStoreState').mockReturnValue({
      serverConfig: {
        agentGatewayProtocol: mockServer.agentGatewayProtocol,
        agentGatewayUrl: GATEWAY_URL,
        enableGatewayMode: true,
      },
    } as unknown as ReturnType<typeof serverConfigStore.getServerConfigStoreState>);
    vi.mocked(messageService.getMessages).mockClear();
  });

  afterEach(() => {
    resetGatewayMuxRegistry();
    delete (globalThis as any).window;
    vi.restoreAllMocks();
  });

  describe('connectToGateway', () => {
    it('keeps Go on v2 across failures even when the legacy deployment is v1', () => {
      mockServer.agentGatewayProtocol = 1;
      const { action, mux, muxClient, v1Client } = createTestAction();

      action.connectToGateway({
        engine: 'go-v1',
        gatewayUrl: GO_GATEWAY_URL,
        operationId: 'op-go',
        token: '',
        topicId: 'topic-1',
      });
      mux.emit('unavailable');

      expect(action.resolveGatewayMux).toHaveBeenCalledWith(
        expect.objectContaining({ engine: 'go-v1', gatewayUrl: GO_GATEWAY_URL }),
      );
      expect(muxClient.connect).toHaveBeenCalledTimes(1);
      expect(v1Client.connect).not.toHaveBeenCalled();
    });

    it('adapts the operation on the identity mux instead of dialing a v1 socket', () => {
      const { action, mux, muxClient, state, v1Client } = createTestAction();

      action.connectToGateway({
        agentShareId: 'share-1',
        executor: true,
        gatewayUrl: GATEWAY_URL,
        operationId: 'op-1',
        resumeOnConnect: true,
        token: 'unused-in-mux',
        topicId: 'topic-1',
      });

      expect(action.resolveGatewayMux).toHaveBeenCalledWith({
        agentShareId: 'share-1',
        gatewayUrl: GATEWAY_URL,
      });
      expect(action.createMuxClient).toHaveBeenCalledWith(mux, 'op-1', {
        executor: true,
        resumeOnConnect: true,
      });
      expect(action.createClient).not.toHaveBeenCalled();
      expect(muxClient.connect).toHaveBeenCalled();
      expect(v1Client.connect).not.toHaveBeenCalled();
      expect(state.gatewayConnections['op-1']).toMatchObject({
        client: muxClient,
        status: 'connecting',
      });
    });

    it('keeps the v1 per-operation socket byte-for-byte on a v1 deployment', () => {
      mockServer.agentGatewayProtocol = 1;
      const { action, state, v1Client } = createTestAction();

      action.connectToGateway({
        executor: true,
        gatewayUrl: GATEWAY_URL,
        operationId: 'op-1',
        token: 'tok',
        topicId: 'topic-1',
      });

      expect(action.createClient).toHaveBeenCalledWith({
        clientId: expect.any(String),
        gatewayUrl: GATEWAY_URL,
        operationId: 'op-1',
        resumeOnConnect: undefined,
        token: 'tok',
      });
      expect(action.resolveGatewayMux).not.toHaveBeenCalled();
      expect(action.createMuxClient).not.toHaveBeenCalled();
      expect(v1Client.connect).toHaveBeenCalled();
      expect(state.gatewayConnections['op-1'].client).toBe(v1Client);
    });

    it('resolves the page-wide registry mux by default', () => {
      const { action } = createTestAction();
      action.resolveGatewayMux = getGatewayMux;

      action.connectToGateway({
        gatewayUrl: GATEWAY_URL,
        operationId: 'op-1',
        token: 'tok',
        topicId: 'topic-1',
      });

      expect(action.createMuxClient).toHaveBeenCalledWith(
        getGatewayMux({ gatewayUrl: GATEWAY_URL }),
        'op-1',
        expect.anything(),
      );
    });

    it('forwards a resume gap as a notify_update so the handler refetches from DB', () => {
      const onEvent = vi.fn();
      const { action, muxClient } = createTestAction();

      action.connectToGateway({
        gatewayUrl: GATEWAY_URL,
        onEvent,
        operationId: 'op-1',
        token: 'tok',
        topicId: 'topic-1',
      });

      muxClient.emit('resume_complete', { gap: false, status: 'running' });
      expect(onEvent).not.toHaveBeenCalled();

      muxClient.emit('resume_complete', { gap: true, status: 'running' });
      expect(onEvent).toHaveBeenCalledTimes(1);
      expect(onEvent).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: 'op-1', type: 'notify_update' }),
      );
    });

    it('records mux lifecycle notices in gatewayFeed, attaching once per mux', () => {
      const { action, mux, state } = createTestAction({
        refreshTopic: vi.fn().mockResolvedValue(undefined),
      });

      action.connectToGateway({
        gatewayUrl: GATEWAY_URL,
        operationId: 'op-1',
        token: 'tok',
        topicId: 'topic-1',
      });
      action.connectToGateway({
        gatewayUrl: GATEWAY_URL,
        operationId: 'op-2',
        token: 'tok',
        topicId: 'topic-2',
      });

      const lifecycleAttachments = vi
        .mocked(mux.on)
        .mock.calls.filter(([event]) => event === 'lifecycle');
      expect(lifecycleAttachments).toHaveLength(1);

      mux.emit('lifecycle', {
        at: 1_700_000_000_000,
        meta: { agentId: 'agent-1', topicId: 'topic-9' },
        operationId: 'op-9',
        status: 'running',
        type: 'op_lifecycle',
      });
      mux.emit('lifecycle', {
        at: 1_700_000_000_500,
        operationId: 'op-9',
        status: 'gone',
        type: 'op_lifecycle',
      });

      expect(state.gatewayFeed).toEqual({
        'op-9': { at: 1_700_000_000_500, meta: undefined, status: 'gone' },
      });
    });

    it('keeps one-shot relay channels out of gatewayFeed', () => {
      const { action, mux, state } = createTestAction();

      action.connectToGateway({
        gatewayUrl: GATEWAY_URL,
        operationId: 'op-1',
        token: 'tok',
        topicId: 'topic-1',
      });
      mux.emit('lifecycle', {
        at: 1_700_000_000_000,
        meta: { scope: 'llm_call' },
        operationId: 'llmcall:user-1:0b7c1d2e-aaaa',
        status: 'running',
        type: 'op_lifecycle',
      });

      expect(state.gatewayFeed).toEqual({});
    });

    it('survives without an auth_expired round trip (token is minted per dial)', () => {
      const { action, muxClient, state } = createTestAction();

      action.connectToGateway({
        gatewayUrl: GATEWAY_URL,
        operationId: 'op-1',
        token: 'tok',
        topicId: 'topic-1',
      });

      // The adapter never emits it; the handler is registered but inert.
      expect(vi.mocked(muxClient.on).mock.calls.some(([e]) => e === 'auth_expired')).toBe(true);
      expect(muxClient.updateToken).not.toHaveBeenCalled();
      expect(aiAgentService.refreshGatewayToken).not.toHaveBeenCalled();
      expect(state.gatewayConnections['op-1'].status).toBe('connecting');
    });
  });

  describe('fallback to v1 when the mux is unavailable', () => {
    const connectParams = (operationId: string) => ({
      executor: true,
      gatewayUrl: GATEWAY_URL,
      localOperationId: `local-${operationId}`,
      operationId,
      token: 'tok',
      topicId: 'topic-1',
    });

    it('re-establishes every live operation on the v1 socket, resuming', () => {
      const { action, mux, state, v1Client } = createTestAction();
      state.operations = Object.fromEntries(
        ['op-1', 'op-2'].map((id) => [
          `local-${id}`,
          {
            id: `local-${id}`,
            type: 'execServerAgentRuntime',
            status: 'running',
            metadata: { serverOperationId: id },
          },
        ]),
      );
      state.completeOperation = vi.fn();

      action.connectToGateway(connectParams('op-1'));
      action.connectToGateway(connectParams('op-2'));
      expect(action.createClient).not.toHaveBeenCalled();

      mux.emit('unavailable', 'no usable connection after 3 attempts');

      expect(action.createClient).toHaveBeenCalledTimes(2);
      expect(action.createClient).toHaveBeenNthCalledWith(1, {
        clientId: expect.any(String),
        gatewayUrl: GATEWAY_URL,
        operationId: 'op-1',
        // The run kept executing on the server while the mux was failing, so a
        // fresh subscribe would skip everything it missed.
        resumeOnConnect: true,
        token: 'tok',
      });
      expect(v1Client.connect).toHaveBeenCalledTimes(2);
      expect(state.gatewayConnections['op-1'].client).toBe(v1Client);
      expect(state.gatewayConnections['op-2'].client).toBe(v1Client);
      expect(state.completeOperation).not.toHaveBeenCalled();
    });

    it('resumes the v1 socket from the cursor the mux had already delivered', () => {
      const { action, mux, muxClient } = createTestAction();

      action.connectToGateway(connectParams('op-1'));
      // Mid-run: the shared socket had streamed through event 42 before dying.
      (muxClient as { lastEventId: string }).lastEventId = '42';
      mux.emit('unavailable', 'no usable connection after 3 attempts');

      // Replaying from the start would re-apply chunks and re-run
      // `tool_execute` events this tab already executed.
      expect(action.createClient).toHaveBeenCalledWith({
        clientId: expect.any(String),
        gatewayUrl: GATEWAY_URL,
        lastEventId: '42',
        operationId: 'op-1',
        resumeOnConnect: true,
        token: 'tok',
      });
    });

    it('sends later connects straight to v1 without touching the mux again', () => {
      const { action, mux } = createTestAction();

      action.connectToGateway(connectParams('op-1'));
      mux.emit('unavailable', 'auth_failed');
      vi.mocked(action.createMuxClient).mockClear();

      action.connectToGateway(connectParams('op-2'));

      expect(action.createMuxClient).not.toHaveBeenCalled();
      expect(action.createClient).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: 'op-2' }),
      );
    });

    it('delivers tool results the mux had queued once the v1 socket connects', () => {
      const { action, mux, state, v1Client } = createTestAction();
      const pending = { content: 'tool output', success: true, toolCallId: 'call_1' };
      vi.mocked(mux.takePendingToolResults).mockImplementation((operationId) =>
        operationId === 'op-1' ? [pending] : [],
      );

      action.connectToGateway(connectParams('op-1'));
      mux.emit('unavailable', 'no usable connection after 3 attempts');

      // The executing tool was already told this result was sent; losing it
      // would park the run until the server's tool timeout.
      expect(mux.takePendingToolResults).toHaveBeenCalledWith('op-1');
      expect(v1Client.sendToolResult).not.toHaveBeenCalled();

      state.gatewayConnections['op-1'].status = 'connected';
      v1Client.emit('connected');

      expect(v1Client.sendToolResult).toHaveBeenCalledWith(pending);
    });

    it('keeps retrying a carried-over result on the next connect if the first send fails', () => {
      const { action, mux, v1Client } = createTestAction();
      const pending = { content: 'tool output', success: true, toolCallId: 'call_1' };
      vi.mocked(mux.takePendingToolResults).mockReturnValue([pending]);
      vi.mocked(v1Client.sendToolResult).mockReturnValueOnce(false).mockReturnValue(true);

      action.connectToGateway(connectParams('op-1'));
      mux.emit('unavailable', 'auth_failed');
      v1Client.emit('connected');
      v1Client.emit('connected');
      v1Client.emit('connected');

      expect(v1Client.sendToolResult).toHaveBeenCalledTimes(2);
    });

    it('leaves a completed operation alone', () => {
      const { action, mux } = createTestAction();

      action.connectToGateway(connectParams('op-1'));
      action.disconnectFromGateway('op-1');
      mux.emit('unavailable', 'auth_failed');

      expect(action.createClient).not.toHaveBeenCalled();
    });
  });

  describe('warmupGatewayMux', () => {
    const withServerConfig = (serverConfig: Record<string, unknown>) => {
      (globalThis as any).window = {
        global_serverConfigStore: {
          getState: () => ({
            serverConfig: {
              agentGatewayProtocol: mockServer.agentGatewayProtocol,
              ...serverConfig,
            },
          }),
        },
      };
    };

    it('dials the identity mux on app entry and attaches the feed once', () => {
      withServerConfig({ agentGatewayUrl: GATEWAY_URL, enableGatewayMode: true });
      const { action, mux, state } = createTestAction();

      action.warmupGatewayMux();
      action.warmupGatewayMux();

      expect(action.resolveGatewayMux).toHaveBeenCalledWith({ gatewayUrl: GATEWAY_URL });
      expect(mux.connect).toHaveBeenCalledTimes(2);
      mux.emit('lifecycle', {
        at: 1,
        operationId: 'op-feed',
        status: 'running',
        type: 'op_lifecycle',
      });
      expect(Object.keys(state.gatewayFeed)).toEqual(['op-feed']);
    });

    it.each([true, false])(
      'warms up from module config when mode is %s without window',
      (enabled) => {
        const { action, mux } = createTestAction();
        Reflect.deleteProperty(globalThis, 'window');
        vi.spyOn(serverConfigStore, 'getServerConfigStoreState').mockReturnValue({
          serverConfig: {
            agentGatewayProtocol: 2,
            agentGatewayUrl: GATEWAY_URL,
            enableGatewayMode: enabled,
          },
        } as unknown as ReturnType<typeof serverConfigStore.getServerConfigStoreState>);

        action.warmupGatewayMux();

        if (enabled) {
          expect(action.resolveGatewayMux).toHaveBeenCalledWith({ gatewayUrl: GATEWAY_URL });
          expect(mux.connect).toHaveBeenCalledOnce();
        } else {
          expect(action.resolveGatewayMux).not.toHaveBeenCalled();
          expect(mux.connect).not.toHaveBeenCalled();
        }
      },
    );

    it('is a no-op without gateway mode or on a v1 deployment', () => {
      withServerConfig({ agentGatewayUrl: GATEWAY_URL, enableGatewayMode: false });
      const noGateway = createTestAction();
      noGateway.action.warmupGatewayMux();
      expect(noGateway.mux.connect).not.toHaveBeenCalled();

      // The deployment's gateway has no `/v2/ws` at all: dialing it would only
      // burn the client's fallback budget on 404s.
      mockServer.agentGatewayProtocol = 1;
      withServerConfig({ agentGatewayUrl: GATEWAY_URL, enableGatewayMode: true });
      const v1Deployment = createTestAction();
      v1Deployment.action.warmupGatewayMux();
      expect(v1Deployment.mux.connect).not.toHaveBeenCalled();
    });
  });

  describe('warmupGatewayMux on the Go gateway', () => {
    const withGo = (serverConfig: Record<string, unknown>) => {
      (globalThis as any).window = {
        global_serverConfigStore: { getState: () => ({ serverConfig }) },
      };
    };

    it('dials the socket that later runs subscribe on, and feeds lifecycle notices', () => {
      // Neither the legacy gateway mode nor its protocol version says anything about Go.
      withGo({ agentGatewayProtocol: 1, goAgentGatewayUrl: GATEWAY_URL });
      const { action, mux, state } = createTestAction();

      action.warmupGatewayMux('go-v1');
      action.connectToGateway({
        engine: 'go-v1',
        gatewayUrl: GATEWAY_URL,
        operationId: 'op-1',
        token: '',
        topicId: 'topic-1',
      });

      expect(mux.connect).toHaveBeenCalledOnce();
      const [warmed, connected] = vi.mocked(action.resolveGatewayMux).mock.calls;
      expect(warmed[0]).toEqual({ engine: 'go-v1', gatewayUrl: GATEWAY_URL });
      expect(connected[0]).toEqual(warmed[0]);

      mux.emit('lifecycle', {
        at: 1,
        operationId: 'op_1798459200000_agt_a_tpc_elsewhere_go_0123456789abcdef',
        status: 'running',
        type: 'op_lifecycle',
      });
      expect(Object.keys(state.gatewayFeed)).toEqual([
        'op_1798459200000_agt_a_tpc_elsewhere_go_0123456789abcdef',
      ]);
    });

    it('tells the views that follow a run elsewhere', () => {
      withGo({ goAgentGatewayUrl: GATEWAY_URL });
      const { action, mux } = createTestAction();
      const read = vi.fn();
      const stop = realtimeHub.subscribe({ kind: 'operation', topicId: 'topic-1' }, read);

      action.warmupGatewayMux('go-v1');
      mux.emit('lifecycle', {
        at: 1,
        meta: { topicId: 'topic-1' },
        operationId: 'op_1798459200000_agt_a_tpc_watched_go_0123456789abcdef',
        status: 'running',
        type: 'op_lifecycle',
      });
      stop();

      expect(read).toHaveBeenCalledWith(
        expect.objectContaining({
          operationId: 'op_1798459200000_agt_a_tpc_watched_go_0123456789abcdef',
        }),
      );
    });

    it('is a no-op where Go is not deployed', () => {
      withGo({ agentGatewayProtocol: 2, agentGatewayUrl: GATEWAY_URL, enableGatewayMode: true });
      const { action, mux } = createTestAction();
      action.warmupGatewayMux('go-v1');
      expect(mux.connect).not.toHaveBeenCalled();
    });
  });

  describe('executor ownership', () => {
    const execResult = {
      agentId: 'agent-1',
      assistantMessageId: 'ast-1',
      autoStarted: true,
      createdAt: new Date().toISOString(),
      message: 'ok',
      operationId: 'server-op-1',
      status: 'created',
      success: true,
      timestamp: new Date().toISOString(),
      token: 'test-token',
      topicId: 'topic-1',
      userMessageId: 'usr-1',
    };

    beforeEach(() => {
      (globalThis as any).window = {
        global_serverConfigStore: {
          getState: () => ({
            serverConfig: {
              agentGatewayProtocol: mockServer.agentGatewayProtocol,
              agentGatewayUrl: GATEWAY_URL,
              goAgentGatewayUrl: GO_GATEWAY_URL,
            },
          }),
        },
      };
    });

    it.each([
      [undefined, GATEWAY_URL],
      ['go-v1', GO_GATEWAY_URL],
    ] as const)('subscribes as executor on the accepted engine %s', async (engine, gatewayUrl) => {
      const connectToGateway = vi.fn();
      const updateTopicStatus = vi.fn();
      const { action } = createTestAction({
        associateMessageWithOperation: vi.fn(),
        connectToGateway,
        internal_dispatchTopic: vi.fn(),
        internal_replaceTopicId: vi.fn(),
        moveQueuedMessages: vi.fn(),
        moveVoiceMessages: vi.fn(),
        onOperationCancel: vi.fn(),
        refreshTopic: vi.fn().mockResolvedValue(undefined),
        replaceMessages: vi.fn(),
        startOperation: vi.fn(() => ({ operationId: 'gw-op-1' })),
        switchTopic: vi.fn(),
        topicDataMap: {},
        updateTopicStatus,
      });
      vi.mocked(aiAgentService.execAgentTask).mockResolvedValue({ ...execResult, engine } as any);

      await action.executeGatewayAgent({
        context: { agentId: 'agent-1', scope: 'main', threadId: null, topicId: 'topic-1' },
        message: 'Hello',
      });

      // A Go run can already be settled when the admission response arrives.
      // Legacy/hetero runs pass `runOperationId` so the server drops late writes
      // after a fast run has already settled.
      if (engine === 'go-v1') expect(updateTopicStatus).not.toHaveBeenCalled();
      else
        expect(updateTopicStatus).toHaveBeenCalledWith(
          expect.objectContaining({ runOperationId: 'server-op-1', status: 'running' }),
        );
      expect(connectToGateway).toHaveBeenCalledWith(
        expect.objectContaining({ executor: true, gatewayUrl, operationId: 'server-op-1' }),
      );
    });

    it('shows after a reload that the model keeps the run waiting', async () => {
      const updateOperationMetadata = vi.fn();
      const { action, muxClient } = createTestAction({
        activeAgentId: 'agent-1',
        associateMessageWithOperation: vi.fn(),
        connectToGateway: (params: any): void => action.connectToGateway(params),
        messagesMap: {},
        onOperationCancel: vi.fn(),
        startOperation: vi.fn(() => ({ operationId: 'gw-op-reconnect' })),
        topicDataMap: {},
        updateOperationMetadata,
      });
      vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValueOnce({
        modelWait: {
          at: 121_000,
          elapsedMs: 120_000,
          llmCallId: 'server-op-1:0:g:1',
          since: 1000,
          state: 'first_chunk',
        },
        token: 'fresh-token',
      });

      await action.reconnectToGatewayOperation({
        assistantMessageId: 'ast-1',
        operationId: 'server-op-1',
        topicId: 'topic-1',
      });
      await vi.waitFor(() =>
        expect(updateOperationMetadata).toHaveBeenCalledWith('gw-op-reconnect', {
          modelWait: expect.objectContaining({ messageId: 'ast-1', stage: 'first_chunk' }),
        }),
      );

      // The socket drops, and the model goes on in the meantime.
      vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValueOnce({
        modelWait: null,
        token: 'fresh-token',
      });
      muxClient.emit('connected');
      muxClient.emit('connected');
      await vi.waitFor(() =>
        expect(updateOperationMetadata).toHaveBeenLastCalledWith('gw-op-reconnect', {
          modelWait: undefined,
        }),
      );
    });

    it.each([
      [undefined, GATEWAY_URL],
      ['go-v1', GO_GATEWAY_URL],
    ] as const)('resumes a %s operation as a passive viewer', async (engine, gatewayUrl) => {
      const connectToGateway = vi.fn();
      const { action } = createTestAction({
        activeAgentId: 'agent-1',
        associateMessageWithOperation: vi.fn(),
        connectToGateway,
        messagesMap: { 'agent-1_topic-1': [{ createdAt: Date.now(), id: 'ast-1' }] },
        onOperationCancel: vi.fn(),
        startOperation: vi.fn(() => ({ operationId: 'gw-op-reconnect' })),
        topicDataMap: {},
      });
      vi.mocked(aiAgentService.listQueuedFollowUps).mockClear();
      vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValue({
        engine,
        token: 'fresh-token',
      } as any);

      await action.reconnectToGatewayOperation({
        assistantMessageId: 'ast-1',
        engine,
        operationId: 'server-op-1',
        topicId: 'topic-1',
      });

      expect(aiAgentService.listQueuedFollowUps).toHaveBeenCalledTimes(1);
      expect(connectToGateway).toHaveBeenCalledWith(
        expect.objectContaining({ executor: false, gatewayUrl, operationId: 'server-op-1' }),
      );
    });

    it('a resume gap on a real run handler refetches the topic messages from DB', async () => {
      // Capture the exact params executeGatewayAgent hands to connectToGateway
      // (real event router + handler), then open the connection for real.
      const captured = vi.fn();
      const replaceMessages = vi.fn();
      const { action, muxClient } = createTestAction({
        associateMessageWithOperation: vi.fn(),
        completeOperation: vi.fn(),
        connectToGateway: captured,
        internal_dispatchTopic: vi.fn(),
        internal_replaceTopicId: vi.fn(),
        moveQueuedMessages: vi.fn(),
        moveVoiceMessages: vi.fn(),
        onOperationCancel: vi.fn(),
        refreshTopic: vi.fn().mockResolvedValue(undefined),
        replaceMessages,
        startOperation: vi.fn(() => ({ operationId: 'gw-op-1' })),
        switchTopic: vi.fn(),
        topicDataMap: {},
        updateTopicStatus: vi.fn(),
      });
      vi.mocked(aiAgentService.execAgentTask).mockResolvedValue(execResult as any);

      await action.executeGatewayAgent({
        context: { agentId: 'agent-1', scope: 'main', threadId: null, topicId: 'topic-1' },
        message: 'Hello',
      });
      action.connectToGateway(captured.mock.calls[0][0]);
      vi.mocked(messageService.getMessages).mockClear();

      muxClient.emit('resume_complete', { gap: true, status: 'running' });
      await flushMicrotasks();

      expect(messageService.getMessages).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: 'agent-1', topicId: 'topic-1' }),
      );
      expect(replaceMessages).toHaveBeenCalled();
    });
  });
});
