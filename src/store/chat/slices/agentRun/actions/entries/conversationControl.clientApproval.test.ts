import type { AgentInstruction, AgentState } from '@lobechat/agent-runtime';
import type { ChatToolPayload, ConversationContext, UIChatMessage } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiAgentService } from '@/services/aiAgent';
import { messageService } from '@/services/message';
import type * as ClientExecutors from '@/store/chat/agents/transports/createClientRuntimeExecutors';
import {
  getStagedToolArguments,
  stageToolArguments,
} from '@/store/chat/slices/agentRun/stagedToolArguments';
import { useChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { createMockMessage } from '../__tests__/fixtures';
import { resetTestEnvironment, setupMockSelectors } from '../__tests__/helpers';

const llm = vi.hoisted(() => ({ call: vi.fn() }));

// Only the model is faked: the approval, the runtime loop, the planner and the
// tool / re-park executors below all run for real.
vi.mock('@/store/chat/agents/transports/createClientRuntimeExecutors', async (importOriginal) => {
  const original = await importOriginal<typeof ClientExecutors>();
  return {
    createClientRuntimeExecutors: (
      ...args: Parameters<typeof original.createClientRuntimeExecutors>
    ) => ({
      ...original.createClientRuntimeExecutors(...args),
      call_llm: async (_instruction: AgentInstruction, state: AgentState) => {
        llm.call(structuredClone(state.messages));
        return { events: [], newState: { ...state, status: 'done' } };
      },
    }),
  };
});
vi.mock('@/store/chat/slices/agentRun/actions/lifecycle/agentSignalBridge', () => ({
  emitClientAgentSignalSourceEvent: vi.fn().mockResolvedValue(undefined),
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

const mainContext: ConversationContext = { agentId: 'agent', topicId: 'topic' };
let context = mainContext;

/** The rows as the message query returns them: `plugin` never carries the call id. */
let database: UIChatMessage[];
let executed: ChatToolPayload[];

/** What the message query returns: group rows only answer to their own group. */
const query = (ctx?: { groupId?: string | null }) =>
  structuredClone((ctx?.groupId ?? null) === (context.groupId ?? null) ? database : []);

const rowOf = (id: string) => database.find((row) => row.id === id)!;

/** What the card reads. */
const shownStatus = (id: string) =>
  useChatStore.getState().dbMessagesMap[messageMapKey(context)].find((row) => row.id === id)
    ?.pluginIntervention?.status;

const seed = (names: string[]) => {
  const intervention = {
    batchId: 'parked-op:1:assistant',
    operationId: 'parked-op',
    runtimeType: 'client' as const,
    status: 'pending' as const,
  };
  const plugin = (name: string) => ({
    apiName: 'write',
    arguments: JSON.stringify({ path: name }),
    identifier: 'fs',
    type: 'builtin' as const,
  });
  database = [
    createMockMessage({ content: 'write it', id: 'user', role: 'user' }),
    createMockMessage({
      content: '',
      id: 'assistant',
      parentId: 'user',
      role: 'assistant',
      tools: names.map((name) => ({
        ...plugin(name),
        id: `call-${name}`,
        intervention,
        result_msg_id: `tool-${name}`,
      })),
    }),
    ...names.map((name) =>
      createMockMessage({
        content: '',
        id: `tool-${name}`,
        parentId: 'assistant',
        plugin: plugin(name),
        pluginIntervention: intervention,
        role: 'tool',
        tool_call_id: `call-${name}`,
      }),
    ),
  ];
  useChatStore.setState({
    activeAgentId: context.agentId,
    activeTopicId: context.topicId!,
    operations: {},
  });
  useChatStore.getState().replaceMessages(structuredClone(database), { context });
};

beforeEach(() => {
  context = mainContext;
  resetTestEnvironment();
  setupMockSelectors();
  executed = [];
  llm.call.mockReset();

  const store = useChatStore.getState();
  vi.spyOn(store, 'isGatewayModeEnabled').mockReturnValue(false);
  vi.spyOn(store, 'updateTopicStatus').mockResolvedValue(undefined as never);
  vi.spyOn(store, 'refreshMessages').mockImplementation(async () => {
    useChatStore.getState().replaceMessages(query(context), { context });
  });
  vi.spyOn(messageService, 'updateMessagePlugin').mockImplementation(async (id, value, ctx) => {
    const row = rowOf(id);
    const { intervention, ...plugin } = value;
    row.plugin = { ...row.plugin!, ...(plugin as object) };
    if (intervention) {
      row.pluginIntervention = intervention;
      const call = rowOf(row.parentId!).tools!.find((tool) => tool.id === row.tool_call_id)!;
      call.intervention = intervention;
    }
    return { messages: query(ctx), success: true } as never;
  });
  vi.spyOn(messageService, 'updateMessage').mockImplementation(async (id, value, ctx) => {
    Object.assign(rowOf(id), value);
    return { messages: query(ctx), success: true } as never;
  });
  vi.spyOn(messageService, 'batchMutateOrThrow').mockImplementation((async (
    operations: { id: string; value: object }[],
  ) => {
    for (const { id, value } of operations) Object.assign(rowOf(id), value);
  }) as never);
  vi.spyOn(store, 'internal_invokeDifferentTypePlugin').mockImplementation(
    async (id: string, payload: ChatToolPayload) => {
      executed.push(payload);
      const value = { content: `wrote ${payload.arguments}` };
      Object.assign(rowOf(id), value);
      useChatStore
        .getState()
        .internal_dispatchMessage({ id, type: 'updateMessage', value }, { context });
      return { ...value, success: true };
    },
  );
});
afterEach(() => vi.restoreAllMocks());

const failedOperations = () =>
  Object.values(useChatStore.getState().operations).filter(({ status }) => status === 'failed');

describe('approving a tool of a browser-run conversation', () => {
  it('runs the approved call under its own id and lets the model answer', async () => {
    seed(['a']);

    await useChatStore.getState().approveToolCalling('tool-a', '', context);

    expect(failedOperations()).toEqual([]);
    expect(executed).toEqual([expect.objectContaining({ apiName: 'write', id: 'call-a' })]);
    expect(llm.call).toHaveBeenCalledOnce();
    expect(rowOf('tool-a').content).toBe('wrote {"path":"a"}');
  });

  it('runs every tool of an approve-all once and continues the model once', async () => {
    seed(['a', 'b', 'c']);

    await useChatStore.getState().approveAllToolCalls(['tool-a', 'tool-b', 'tool-c'], context);

    expect(failedOperations()).toEqual([]);
    expect(executed.map(({ id }) => id)).toEqual(['call-a', 'call-b', 'call-c']);
    expect(llm.call).toHaveBeenCalledOnce();
  });

  it('keeps the undecided sibling pending, still owned by the browser', async () => {
    seed(['a', 'b']);

    await useChatStore.getState().approveToolCalling('tool-a', '', context);

    expect(failedOperations()).toEqual([]);
    expect(llm.call).not.toHaveBeenCalled();
    expect(rowOf('tool-b').pluginIntervention).toMatchObject({
      runtimeType: 'client',
      status: 'pending',
    });
    expect(rowOf('tool-b').pluginIntervention?.operationId).not.toBe('parked-op');
  });

  it('runs the approved call with the arguments edited on the card', async () => {
    seed(['a']);
    const saveEdits = vi.fn(async () => {
      const edited = { arguments: '{"path":"edited"}' };
      Object.assign(rowOf('tool-a').plugin!, edited);
      useChatStore
        .getState()
        .internal_dispatchMessage(
          { id: 'tool-a', type: 'updateMessagePlugin', value: edited },
          { context },
        );
    });

    await useChatStore.getState().approveToolCalling('tool-a', '', context, {
      editedArguments: { path: 'edited' },
      onLegacyEditFallback: saveEdits,
    });

    expect(saveEdits).toHaveBeenCalledOnce();
    expect(executed).toEqual([
      expect.objectContaining({ arguments: '{"path":"edited"}', id: 'call-a' }),
    ]);
    expect(llm.call).toHaveBeenCalledOnce();
  });

  it('waits for the undecided sibling before the model reads a rejection', async () => {
    seed(['a', 'b']);
    const store = useChatStore.getState();

    await store.rejectAndContinueToolCalling('tool-a', 'not this one', context);
    expect(llm.call).not.toHaveBeenCalled();

    await store.approveToolCalling('tool-b', '', context);
    expect(failedOperations()).toEqual([]);
    expect(executed.map(({ id }) => id)).toEqual(['call-b']);
    expect(llm.call).toHaveBeenCalledOnce();
  });

  it.each<ConversationContext>([
    { ...mainContext, documentId: 'document', scope: 'page' },
    { ...mainContext, groupId: 'group', scope: 'group' },
  ])('decides each call on its own in a $scope conversation', async (scoped) => {
    context = scoped;
    seed(['a', 'b']);
    const store = useChatStore.getState();

    await store.rejectAndContinueToolCalling('tool-a', 'not this one', context);
    expect(llm.call).not.toHaveBeenCalled();

    await store.approveToolCalling('tool-b', '', context);
    expect(failedOperations()).toEqual([]);
    expect(executed.map(({ id }) => id)).toEqual(['call-b']);
    expect(llm.call).toHaveBeenCalledOnce();
    expect(Object.keys(useChatStore.getState().dbMessagesMap)).toEqual([messageMapKey(context)]);
  });

  it('runs nothing and keeps the topic waiting when the edited arguments cannot be saved', async () => {
    seed(['a']);
    const store = useChatStore.getState();

    await expect(
      store.approveToolCalling('tool-a', '', context, {
        editedArguments: { path: 'edited' },
        onLegacyEditFallback: () => Promise.reject(new Error('offline')),
      }),
    ).rejects.toThrow('offline');

    expect(executed).toEqual([]);
    expect(rowOf('tool-a').pluginIntervention?.status).toBe('pending');
    expect(shownStatus('tool-a')).toBe('pending');
    expect(store.updateTopicStatus).not.toHaveBeenCalled();
  });

  it('honours a Stop pressed while the edited arguments are being saved', async () => {
    seed(['a']);
    const store = useChatStore.getState();

    await store.approveToolCalling('tool-a', '', context, {
      editedArguments: { path: 'edited' },
      onLegacyEditFallback: async () => {
        const [approval] = Object.values(useChatStore.getState().operations);
        store.cancelOperation(approval.id, 'user stopped');
      },
    });

    expect(executed).toEqual([]);
    expect(llm.call).not.toHaveBeenCalled();
    expect(rowOf('tool-a').pluginIntervention?.status).toBe('pending');
    expect(shownStatus('tool-a')).toBe('pending');
  });

  it('drops the edits of a decided card, and keeps those of an open one', async () => {
    seed(['a', 'b', 'c']);
    for (const name of ['a', 'b', 'c']) stageToolArguments(`tool-${name}`, { path: 'edited' });
    const store = useChatStore.getState();

    await store.approveToolCalling('tool-a', '', context);
    await store.rejectAndContinueToolCalling('tool-b', 'no', context);
    await expect(
      store.approveToolCalling('tool-c', '', context, {
        editedArguments: { path: 'edited' },
        onLegacyEditFallback: () => Promise.reject(new Error('offline')),
      }),
    ).rejects.toThrow('offline');

    expect(getStagedToolArguments()).toEqual({ 'tool-c': { path: 'edited' } });
  });

  it('closes the whole batch in the browser when the card is stopped', async () => {
    seed(['a', 'b']);
    stageToolArguments('tool-a', { path: 'edited' });
    const stopOnServer = vi.spyOn(aiAgentService, 'stopPendingApproval');
    const store = useChatStore.getState();

    await store.stopPendingApproval(['tool-a', 'tool-b'], context);

    expect(stopOnServer).not.toHaveBeenCalled();
    for (const id of ['tool-a', 'tool-b']) {
      expect(rowOf(id).pluginIntervention?.status).toBe('aborted');
      expect(rowOf(id).content).toBe('Tool execution was aborted by user.');
      expect(shownStatus(id)).toBe('aborted');
    }
    expect(executed).toEqual([]);
    expect(llm.call).not.toHaveBeenCalled();
    expect(getStagedToolArguments()['tool-a']).toBeUndefined();
    expect(store.updateTopicStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'active', topicId: 'topic' }),
    );
  });

  it('keeps the card and its edit when the stop cannot be saved', async () => {
    seed(['a']);
    stageToolArguments('tool-a', { path: 'edited' });
    const store = useChatStore.getState();
    vi.mocked(messageService.updateMessagePlugin).mockRejectedValueOnce(new Error('offline'));

    await expect(store.stopPendingApproval(['tool-a'], context)).rejects.toThrow('offline');
    expect(shownStatus('tool-a')).toBe('pending');
    expect(getStagedToolArguments()['tool-a']).toEqual({ path: 'edited' });
    expect(store.updateTopicStatus).not.toHaveBeenCalled();

    await store.stopPendingApproval(['tool-a'], context);
    expect(rowOf('tool-a').pluginIntervention?.status).toBe('aborted');
  });

  it('continues the model after the only pending call is rejected', async () => {
    seed(['a']);

    await useChatStore.getState().rejectAndContinueToolCalling('tool-a', 'no', context);

    expect(executed).toEqual([]);
    expect(llm.call).toHaveBeenCalledOnce();
    expect(rowOf('tool-a').pluginIntervention?.status).toBe('rejected');
  });
});
