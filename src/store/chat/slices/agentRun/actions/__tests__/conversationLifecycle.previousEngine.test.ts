import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as gatewayMode from '@/helpers/gatewayMode';
import { agentService } from '@/services/agent';
import { aiChatService } from '@/services/aiChat';
import { topicService } from '@/services/topic';
import * as agentStore from '@/store/agent';
import { getSessionStoreState } from '@/store/session';

import { useChatStore } from '../../../../store';
import { executeDirectMention } from '../dispatch/directMentionExecutor';
import * as runCwd from '../entries/conversationLifecycle/runCwd';
import { createMockAgentConfig, createMockMessage, TEST_IDS } from './fixtures';
import { resetTestEnvironment, setupMockSelectors, spyOnMessageService } from './helpers';

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { session: { updateSession: { mutate: vi.fn().mockResolvedValue(undefined) } } },
}));
vi.mock('../dispatch/directMentionExecutor', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  executeDirectMention: vi.fn(),
}));

const agentId = TEST_IDS.SESSION_ID;
const topicId = TEST_IDS.TOPIC_ID;
const context = { agentId, threadId: null, topicId };
const send = (params: object = {}) =>
  act(async () => {
    await useChatStore.getState().sendMessage({ context, message: 'hello', ...params });
  });
const editorData = (...children: object[]) => ({
  root: { children: [{ children, type: 'paragraph' }] },
});
const bind = (harness?: 'go-v1') =>
  useChatStore.setState({
    topicDetailMap: { [topicId]: { id: topicId, metadata: { harness } } } as never,
  });

beforeEach(() => {
  resetTestEnvironment();
  setupMockSelectors();
  spyOnMessageService();
  vi.mocked(executeDirectMention).mockReset();
  vi.spyOn(getSessionStoreState(), 'triggerSessionUpdate').mockResolvedValue(undefined);
  vi.spyOn(agentService, 'getAgentConfigById').mockResolvedValue(createMockAgentConfig() as any);
  vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue({
    goAgentGatewayUrl: 'https://go.example',
  } as never);
  vi.spyOn(aiChatService, 'sendMessageInServer').mockResolvedValue({
    assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
    messages: [
      createMockMessage({ id: TEST_IDS.USER_MESSAGE_ID, role: 'user' }),
      createMockMessage({ id: TEST_IDS.ASSISTANT_MESSAGE_ID, role: 'assistant' }),
    ],
    topicId,
    userMessageId: TEST_IDS.USER_MESSAGE_ID,
  } as any);
  useChatStore.setState({
    activeAgentId: agentId,
    activeTopicId: topicId,
    executeClientAgent: vi.fn(),
    executeGatewayAgent: vi.fn(),
    mainInputEditor: null,
    refreshMessages: vi.fn(),
    refreshThreads: vi.fn(),
    refreshTopic: vi.fn(),
    topicDataMap: {},
    topicDetailMap: {},
  });
});

afterEach(() => vi.restoreAllMocks());

// A deployment that offers the Go engine must not change these.
describe('a send on the previous engine', () => {
  it('shows and sends the message in a topic that is not loaded and cannot be read', async () => {
    let shown: unknown;
    const read = vi.spyOn(topicService, 'getTopicDetail').mockImplementation(async () => {
      shown ??= useChatStore.getState().operationsByType.sendMessage?.length;
      return null;
    });

    await send();

    expect(shown).toBe(1);
    expect(read).toHaveBeenCalledOnce();
    expect(aiChatService.sendMessageInServer).toHaveBeenCalledOnce();
    expect(useChatStore.getState().executeClientAgent).toHaveBeenCalledOnce();
  });

  it.each([
    ['asks the mentioned agent at once', undefined, 1],
    ['queues the mention of a Go topic', 'go-v1' as const, 0],
  ])('%s while a run is live', async (_label, harness, mentions) => {
    const mentioned = 'agent-mentioned';
    vi.spyOn(agentStore, 'getAgentStoreState').mockReturnValue({
      ...agentStore.getAgentStoreState(),
      agentMap: { [agentId]: {}, [mentioned]: {} },
    } as never);
    bind(harness);
    const resolveRun = vi.spyOn(runCwd, 'resolveSendProjectRun');
    act(() => {
      useChatStore.getState().startOperation({ context, type: 'execServerAgentRuntime' });
    });

    await send({
      editorData: editorData(
        { label: 'B', metadata: { id: mentioned, type: 'agent' }, type: 'mention' },
        { text: ' hello', type: 'text' },
      ),
    });

    expect(resolveRun.mock.calls.filter(([run]) => run.directMentionRoute)).toHaveLength(mentions);
  });

  it('resolves where /newTopic runs from the topic it was typed in', async () => {
    bind();
    const resolveRun = vi.spyOn(runCwd, 'resolveSendProjectRun');

    await send({
      editorData: editorData(
        {
          actionCategory: 'command',
          actionLabel: 'New Topic',
          actionType: 'newTopic',
          type: 'action-tag',
        },
        { text: 'hello', type: 'text' },
      ),
    });

    expect(resolveRun.mock.calls.map(([run]) => run.context.topicId)).toEqual([topicId]);
  });

  it('answers the last message on screen once the checks before the send are done', async () => {
    bind();
    const rows = [
      createMockMessage({ createdAt: 1, id: 'question', role: 'user' }),
      createMockMessage({ createdAt: 2, id: 'answer', parentId: 'question', role: 'assistant' }),
    ];
    act(() => useChatStore.getState().replaceMessages(rows.slice(0, 1), { context }));
    const resolveRun = runCwd.resolveSendProjectRun;
    vi.spyOn(runCwd, 'resolveSendProjectRun').mockImplementation(async (params) => {
      useChatStore.getState().replaceMessages(rows, { context });
      return resolveRun(params);
    });

    await send();

    expect(vi.mocked(aiChatService.sendMessageInServer).mock.calls[0][0]).toMatchObject({
      newUserMessage: { parentId: 'answer' },
    });
  });
});

// The marks of the new engine wait for a deployment that has it.
describe('a send where Go is not deployed', () => {
  const newTopic = {
    editorData: editorData(
      {
        actionCategory: 'command',
        actionLabel: 'New Topic',
        actionType: 'newTopic',
        type: 'action-tag',
      },
      { text: 'hello', type: 'text' },
    ),
  };
  const compact = {
    editorData: editorData({
      actionCategory: 'command',
      actionLabel: 'Compact',
      actionType: 'compact',
      type: 'action-tag',
    }),
  };
  /** Everything a send asks of the services, with the ids it generates left out. */
  const requests = async (
    marked: boolean,
    config: object,
    params?: object,
    before?: () => unknown,
  ) => {
    vi.mocked(gatewayMode.getGatewayServerConfig).mockReturnValue(config as never);
    vi.spyOn(gatewayMode, 'resolveGatewayModeEnabled').mockReturnValue(
      'enableGatewayMode' in config,
    );
    vi.spyOn(agentStore, 'getAgentStoreState').mockReturnValue({
      ...agentStore.getAgentStoreState(),
      agentMap: { [agentId]: { chatConfig: marked ? { newTopicHarness: 'go-v1' } : {} } },
    } as never);
    const read = vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(null);
    const resolveRun = vi.spyOn(runCwd, 'resolveSendProjectRun');
    const executeCompression = vi.fn();
    useChatStore.setState({ executeCompression });
    bind(marked ? 'go-v1' : undefined);
    before?.();

    await send(params);

    const { executeClientAgent, executeGatewayAgent, queuedMessages } = useChatStore.getState();
    return {
      compressions: executeCompression.mock.calls.length,
      gatewayRuns: vi.mocked(executeGatewayAgent).mock.calls.length,
      localRuns: vi.mocked(executeClientAgent).mock.calls.length,
      queued: Object.values(queuedMessages).flat().length,
      resolved: resolveRun.mock.calls.map(([run]) => [run.context.topicId, run.isGatewayMode]),
      topicReads: read.mock.calls.length,
      writes: vi
        .mocked(aiChatService.sendMessageInServer)
        .mock.calls.map(([request]) => [request.topicId, request.newUserMessage.content]),
    };
  };
  const reset = () => {
    vi.clearAllMocks();
    useChatStore.setState({
      operations: {},
      operationsByContext: {},
      queuedMessages: {},
      topicDataMap: {},
    });
  };

  it.each([
    ['a message', {}, undefined],
    ['/newTopic', newTopic, undefined],
    ['/compact', compact, undefined],
    [
      'a message during a run',
      {},
      () =>
        act(() => {
          useChatStore.getState().startOperation({ context, type: 'execServerAgentRuntime' });
        }),
    ],
  ])('treats a marked topic and agent like any other: %s', async (_label, params, before) => {
    for (const config of [{}, { agentGatewayUrl: 'https://gateway.example' }]) {
      const plain = await requests(false, config, params, before);
      reset();
      expect(await requests(true, config, params, before)).toEqual(plain);
      expect(plain.gatewayRuns).toBe(0);
      reset();
    }
  });

  it('continues a marked topic on the gateway of the previous engine', async () => {
    const config = { agentGatewayUrl: 'https://gateway.example', enableGatewayMode: true };
    const plain = await requests(false, config);
    reset();
    expect(await requests(true, config)).toEqual(plain);
    expect(plain).toMatchObject({ gatewayRuns: 1, localRuns: 0, writes: [] });
  });
});
