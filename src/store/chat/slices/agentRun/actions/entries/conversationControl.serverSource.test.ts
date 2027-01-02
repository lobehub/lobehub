import type { ConversationContext } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { lambdaClient } from '@/libs/trpc/client';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';
import {
  getStagedToolArguments,
  stageToolArguments,
} from '@/store/chat/slices/agentRun/stagedToolArguments';
import { operationSelectors } from '@/store/chat/slices/operation/selectors';
import { useChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import {
  createMockAgentConfig,
  createMockMessage,
  createMockResolvedAgentConfig,
} from '../__tests__/fixtures';

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    aiAgent: {
      resolveAgentInterventionBySource: { mutate: vi.fn() },
    },
  },
}));

vi.mock('@/utils/localStorage', () => ({
  AsyncLocalStorage: class {
    getFromLocalStorageSync() {
      return {};
    }
    async getFromLocalStorage() {
      return {};
    }
    async saveToLocalStorage() {}
  },
}));

const context: ConversationContext = {
  agentId: 'member-agent',
  groupId: 'group',
  scope: 'thread',
  threadId: 'member-thread',
  topicId: 'topic',
};
const toolMessageId = 'pending-tool';
const sourceMutation = () =>
  vi.mocked(lambdaClient.aiAgent.resolveAgentInterventionBySource.mutate);

const seed = (serverSource = true) => {
  const message = createMockMessage({
    id: toolMessageId,
    plugin: { apiName: 'askUser', arguments: '{}', identifier: 'lobe-agent', type: 'builtin' },
    pluginIntervention: {
      batchId: serverSource ? 'server-batch' : 'client-op:1:assistant',
      operationId: serverSource ? 'original-server-op' : 'client-op',
      runtimeType: serverSource ? 'server' : 'client',
      status: 'pending',
    },
    role: 'tool',
    tool_call_id: 'call-question',
  });
  const key = messageMapKey(context);
  useChatStore.setState({
    activeAgentId: 'different-active-agent',
    dbMessagesMap: { [key]: [message] },
    gatewayConnections: {},
    messagesMap: { [key]: [message] },
    operations: {},
    questionSubmissions: {},
  });
  const store = useChatStore.getState();
  vi.spyOn(agentSelectors, 'getAgentConfigById').mockReturnValue(() => createMockAgentConfig());
  vi.spyOn(agentByIdSelectors, 'getAgentById').mockReturnValue(() => undefined as any);
  vi.spyOn(store, 'isGatewayModeEnabled').mockReturnValue(false);
  vi.spyOn(store, 'executeGatewayAgent').mockResolvedValue({} as never);
  vi.spyOn(store, 'executeClientAgent').mockResolvedValue(undefined);
  vi.spyOn(store, 'optimisticCreateMessage').mockResolvedValue({
    id: 'synthetic-user',
    messages: [],
  });
  vi.spyOn(store, 'optimisticUpdateMessagePlugin').mockResolvedValue(undefined);
  vi.spyOn(store, 'optimisticUpdateMessageContent').mockResolvedValue(undefined);
  vi.spyOn(store, 'internal_createAgentState').mockReturnValue({
    agentConfig: createMockResolvedAgentConfig(),
    context: { phase: 'init' },
    state: {},
  } as never);
  vi.spyOn(store, 'updateTopicStatus').mockResolvedValue(undefined);
  vi.spyOn(store, 'refreshMessages').mockResolvedValue(undefined);
  return store;
};

beforeEach(() => {
  sourceMutation()
    .mockReset()
    .mockResolvedValue({
      contractVersion: 2,
      state: 'claimed',
      status: 'resolved',
      success: true,
    } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const actions = {
  approve: () => useChatStore.getState().approveToolCalling(toolMessageId, '', context),
  approveAll: () => useChatStore.getState().approveAllToolCalls([toolMessageId], context),
  answer: () =>
    useChatStore.getState().submitToolInteraction(toolMessageId, { Color: 'Blue' }, context),
  reject: () => useChatStore.getState().rejectToolCalling(toolMessageId, 'Denied', context),
  rejectContinue: () =>
    useChatStore.getState().rejectAndContinueToolCalling(toolMessageId, 'Denied', context),
  skip: () => useChatStore.getState().skipToolInteraction(toolMessageId, undefined, context),
  cancel: () => useChatStore.getState().cancelToolInteraction(toolMessageId, context),
};

describe('client tool approval', () => {
  it('runs the tool once when a card and approve-all overlap', async () => {
    const store = seed(false);
    const key = messageMapKey(context);
    const [card] = useChatStore.getState().dbMessagesMap[key];
    const plugin = {
      apiName: 'write',
      arguments: '{}',
      identifier: 'fs',
      type: 'default' as const,
    };
    const messages = [toolMessageId, 'sibling'].map((id) => ({
      ...card,
      content: '',
      id,
      plugin,
      tool_call_id: `call-${id}`,
    }));
    useChatStore.setState({ dbMessagesMap: { [key]: messages }, messagesMap: { [key]: messages } });

    await Promise.all([
      store.approveAllToolCalls([toolMessageId, 'sibling'], context),
      actions.approve(),
    ]);

    expect(
      vi.mocked(store.executeClientAgent).mock.calls.map(([run]) => run.parentMessageId),
    ).toEqual([toolMessageId, 'sibling']);
  });

  it.each([false, true])(
    'ignores a second click after a refresh during the write (Stop: %s)',
    async (stop) => {
      const store = seed(false);
      const { dbMessagesMap } = useChatStore.getState();
      vi.mocked(store.optimisticUpdateMessagePlugin).mockImplementationOnce(async () => {
        if (stop) store.cancelOperations({ messageId: toolMessageId, type: 'approveToolCalling' });
        useChatStore.setState({ dbMessagesMap });
        await actions.approve();
      });

      await actions.approve();

      expect(store.executeClientAgent).toHaveBeenCalledOnce();
    },
  );

  it('preserves a remote abort received during source lookup', async () => {
    const store = seed();
    // The procedure returns a tagged tRPC promise; the mock only needs to resolve.
    sourceMutation().mockImplementationOnce((async () => {
      store.internal_dispatchMessage(
        {
          id: toolMessageId,
          type: 'updateMessage',
          value: { pluginIntervention: { status: 'aborted' } },
        },
        { context },
      );
      return { success: false };
    }) as never);

    await actions.approve();

    expect(store.optimisticUpdateMessagePlugin).not.toHaveBeenCalled();
    expect(store.executeClientAgent).not.toHaveBeenCalled();
    expect(operationSelectors.isMessageProcessing(toolMessageId)(useChatStore.getState())).toBe(
      false,
    );
    expect(
      useChatStore.getState().dbMessagesMap[messageMapKey(context)][0].pluginIntervention?.status,
    ).toBe('aborted');
  });

  it.each([
    { status: 'approved' },
    { status: 'rejected' },
    { status: 'aborted' },
    { resolving: true, status: 'pending' },
  ] as const)(
    'ignores a stale click on a settled or resolving card (%j)',
    async (pluginIntervention) => {
      const store = seed(false);
      store.internal_dispatchMessage(
        { id: toolMessageId, type: 'updateMessage', value: { pluginIntervention } },
        { context },
      );

      await actions.approve();

      expect(store.optimisticUpdateMessagePlugin).not.toHaveBeenCalled();
      expect(store.executeClientAgent).not.toHaveBeenCalled();
    },
  );

  it('allows a fresh approval after a failed write rolls back', async () => {
    const store = seed(false);
    vi.mocked(store.optimisticUpdateMessagePlugin).mockRejectedValueOnce(new Error('save failed'));
    await expect(actions.approve()).rejects.toThrow('save failed');
    expect(operationSelectors.isMessageProcessing(toolMessageId)(useChatStore.getState())).toBe(
      false,
    );
    await actions.approve();
    expect(store.executeClientAgent).toHaveBeenCalledOnce();
  });

  it('restores the pending card when stopped before the approval write starts', async () => {
    const store = seed(false);
    const approval = actions.approve();
    store.cancelOperations({ messageId: toolMessageId, type: 'approveToolCalling' });
    await approval;
    expect(store.optimisticUpdateMessagePlugin).not.toHaveBeenCalled();
    expect(store.executeClientAgent).not.toHaveBeenCalled();
    expect(
      useChatStore.getState().dbMessagesMap[messageMapKey(context)][0].pluginIntervention?.status,
    ).toBe('pending');
  });
});

describe('server-origin intervention with client-configured agent after reload', () => {
  it.each(Object.entries(actions))(
    'routes %s through the original source without local execution',
    async (_name, action) => {
      const store = seed();
      await action();
      expect(sourceMutation()).toHaveBeenCalledWith(
        expect.objectContaining({
          batchId: 'server-batch',
          operationId: 'original-server-op',
          targets: [{ toolCallId: 'call-question', toolMessageId }],
        }),
      );
      expect(store.executeClientAgent).not.toHaveBeenCalled();
      expect(store.optimisticCreateMessage).not.toHaveBeenCalled();
      expect(store.optimisticUpdateMessagePlugin).not.toHaveBeenCalled();
      expect(store.optimisticUpdateMessageContent).not.toHaveBeenCalled();
    },
  );

  it.each(['answer', 'skip'] as const)(
    'routes %s through the source on an insecure origin without crypto.randomUUID',
    async (action) => {
      seed();
      // Browsers expose crypto.randomUUID only in secure contexts (HTTPS or localhost).
      const { getRandomValues } = globalThis.crypto;
      vi.stubGlobal('crypto', { getRandomValues: getRandomValues.bind(globalThis.crypto) });

      await actions[action]();

      expect(sourceMutation()).toHaveBeenCalledWith(
        expect.objectContaining({
          resolutionRequestId: expect.stringMatching(
            /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
          ),
        }),
      );
    },
  );

  it.each(Object.keys(actions) as (keyof typeof actions)[])(
    'falls back to the configured client path for %s when the source is unavailable',
    async (action) => {
      const store = seed();
      sourceMutation().mockResolvedValue({
        contractVersion: 2,
        status: 'unavailable',
        success: false,
      } as never);
      await actions[action]();
      expect(sourceMutation()).toHaveBeenCalled();
      if (action === 'reject' || action === 'cancel') {
        expect(store.executeClientAgent).not.toHaveBeenCalled();
      } else {
        expect(store.executeClientAgent).toHaveBeenCalledOnce();
      }
      expect(store.executeGatewayAgent).not.toHaveBeenCalled();
      expect(store.optimisticUpdateMessagePlugin).toHaveBeenCalled();
      expect(operationSelectors.isMessageProcessing(toolMessageId)(useChatStore.getState())).toBe(
        false,
      );
    },
  );

  it('clears processing when the client rejection continuation fails', async () => {
    const store = seed();
    sourceMutation().mockResolvedValue({ success: false } as never);
    vi.mocked(store.executeClientAgent).mockRejectedValueOnce(new Error('client failed'));
    await actions.rejectContinue();
    expect(operationSelectors.isMessageProcessing(toolMessageId)(useChatStore.getState())).toBe(
      false,
    );
    expect(Object.values(useChatStore.getState().operations)).toContainEqual(
      expect.objectContaining({ status: 'failed' }),
    );
  });

  it.each(['approve', 'answer'] as const)(
    'keeps the configured Gateway legacy path for %s when the source is unavailable',
    async (action) => {
      const store = seed();
      vi.mocked(store.isGatewayModeEnabled).mockReturnValue(true);
      sourceMutation().mockResolvedValue({
        contractVersion: 2,
        status: 'unavailable',
        success: false,
      } as never);
      await actions[action]();
      expect(store.executeGatewayAgent).toHaveBeenCalledOnce();
      expect(store.executeClientAgent).not.toHaveBeenCalled();
      expect(store.optimisticUpdateMessagePlugin).not.toHaveBeenCalled();
    },
  );

  it.each(
    (['approve', 'reject', 'rejectContinue'] as const).flatMap((action) => [
      { action, state: 'claimed', success: true },
      { action, state: 'already_resolved', success: true },
      { action, success: false },
    ]),
  )(
    'drops the staged edits once $action has landed ($state)',
    async ({ action, ...resolution }) => {
      const store = seed();
      vi.mocked(store.isGatewayModeEnabled).mockReturnValue(true);
      stageToolArguments(toolMessageId, { path: 'edited' });
      sourceMutation().mockRejectedValueOnce(new Error('offline'));
      await expect(actions[action]()).rejects.toThrow('offline');
      expect(getStagedToolArguments()).toEqual({ [toolMessageId]: { path: 'edited' } });

      sourceMutation().mockResolvedValue({ contractVersion: 2, ...resolution } as never);
      await actions[action]();
      expect(getStagedToolArguments()).toEqual({});
    },
  );

  it('applies staged approval edits before the client fallback executes', async () => {
    const store = seed();
    sourceMutation().mockResolvedValue({ success: false } as never);
    const prepare = vi.fn(async () => {
      const key = messageMapKey(context);
      const messages = useChatStore.getState().dbMessagesMap[key].map((message) => ({
        ...message,
        plugin: { ...message.plugin!, arguments: '{"path":"edited"}' },
      }));
      useChatStore.setState({ dbMessagesMap: { [key]: messages } });
    });
    await store.approveToolCalling(toolMessageId, '', context, {
      editedArguments: { path: 'edited' },
      onLegacyEditFallback: prepare,
    });
    expect(prepare).toHaveBeenCalledOnce();
    expect(store.executeClientAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        initialContext: expect.objectContaining({
          payload: expect.objectContaining({
            approvedToolCall: expect.objectContaining({ arguments: '{"path":"edited"}' }),
          }),
        }),
      }),
    );
  });

  it('subscribes to the server-created continuation in the original group thread', async () => {
    const store = seed();
    const execution = { operationId: 'server-continuation' };
    sourceMutation().mockResolvedValueOnce({
      contractVersion: 2,
      execution,
      state: 'claimed',
      status: 'resolved',
      success: true,
    } as never);
    await actions.answer();
    expect(store.executeGatewayAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        context,
        precreatedResult: execution,
      }),
    );
    expect(store.executeClientAgent).not.toHaveBeenCalled();
  });

  it('keeps the pending card and surfaces a failed server answer for retry', async () => {
    const store = seed();
    const error = new Error('source unavailable');
    sourceMutation().mockRejectedValueOnce(error);
    await expect(actions.answer()).rejects.toThrow(error);
    expect(store.executeClientAgent).not.toHaveBeenCalled();
    expect(store.optimisticUpdateMessagePlugin).not.toHaveBeenCalled();
    expect(store.optimisticUpdateMessageContent).not.toHaveBeenCalled();
    expect(Object.values(useChatStore.getState().operations)).toEqual([
      expect.objectContaining({ status: 'failed' }),
    ]);
    await actions.answer();
    expect(sourceMutation()).toHaveBeenCalledTimes(2);
    expect(sourceMutation().mock.calls[1][0]).toEqual(sourceMutation().mock.calls[0][0]);
  });

  it('leaves a source already answered elsewhere to the server and refreshes', async () => {
    const store = seed();
    sourceMutation().mockResolvedValueOnce({
      contractVersion: 2,
      state: 'already_resolved',
      status: 'resolved',
      success: true,
    } as never);
    await actions.answer();
    expect(store.refreshMessages).toHaveBeenCalledWith(context);
    expect(store.executeClientAgent).not.toHaveBeenCalled();
    expect(store.executeGatewayAgent).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'keeps a client question on its originating runtime even when gateway mode is %s',
    async (gatewayEnabled) => {
      const store = seed(false);
      vi.mocked(store.isGatewayModeEnabled).mockReturnValue(gatewayEnabled);
      await useChatStore
        .getState()
        .submitToolInteraction(toolMessageId, { Color: 'Blue' }, context, {
          createUserMessage: false,
        });
      expect(sourceMutation()).not.toHaveBeenCalled();
      expect(store.executeClientAgent).toHaveBeenCalledOnce();
      expect(store.optimisticUpdateMessagePlugin).toHaveBeenCalled();
    },
  );
});

describe('a card a run of Go left behind where Go is not deployed', () => {
  const leaveCard = (gatewayMode: boolean) => {
    const store = seed();
    vi.mocked(store.isGatewayModeEnabled).mockReturnValue(gatewayMode);
    store.internal_dispatchMessage(
      {
        id: toolMessageId,
        type: 'updateMessage',
        value: {
          pluginIntervention: {
            batchId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef:1',
            operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
            runtimeType: 'server',
            status: 'pending',
          },
        },
      },
      { context },
    );
    return store;
  };

  it.each([
    ['approve', { resumeApproval: { decision: 'approved' } }],
    ['approveAll', { resumeApprovals: [{ decision: 'approved' }] }],
    ['rejectContinue', { resumeApproval: { decision: 'rejected_continue' } }],
    ['answer', { resumeToolResult: { outcome: 'submitted' } }],
    ['skip', { resumeToolResult: { outcome: 'skipped' } }],
  ] as const)('sends %s as a resume of the previous engine', async (action, request) => {
    const store = leaveCard(true);
    await actions[action]();
    expect(sourceMutation()).not.toHaveBeenCalled();
    expect(store.executeGatewayAgent).toHaveBeenCalledOnce();
    expect(vi.mocked(store.executeGatewayAgent).mock.calls[0][0]).toMatchObject(request);
    expect(store.executeClientAgent).not.toHaveBeenCalled();
  });

  it.each(['approve', 'rejectContinue', 'answer', 'skip'] as const)(
    'goes on in the browser after %s when the previous engine runs there',
    async (action) => {
      const store = leaveCard(false);
      await actions[action]();
      expect(sourceMutation()).not.toHaveBeenCalled();
      expect(store.executeClientAgent).toHaveBeenCalledOnce();
      expect(store.executeGatewayAgent).not.toHaveBeenCalled();
    },
  );
});
