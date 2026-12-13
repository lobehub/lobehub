/** What a locally spawned CLI receives as its turn's system context. */
import { formatRunIdentityContext } from '@lobechat/heterogeneous-agents';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { executeHeterogeneousAgent } from '../transports/hetero/heterogeneousAgentExecutor';
import {
  createMockStore,
  defaultParams,
  setupIpcCapture,
} from './heterogeneousAgentExecutor.testUtils';

vi.mock('@/services/message', () => ({
  messageService: {
    batchMutate: vi.fn(async (operations: any[]) => ({
      results: operations.map((operation, index) => ({
        id: operation.type === 'createMessage' ? operation.message.id : operation.id,
        index,
        success: true,
        type: operation.type,
      })),
      success: true,
    })),
    createMessage: vi.fn(async (params: any) => ({ id: params.id ?? `created-${params.role}` })),
    getMessages: vi.fn(async () => []),
    updateMessage: vi.fn(async () => undefined),
    updateMessageError: vi.fn(async () => ({ success: false })),
    updateToolMessage: vi.fn(async () => undefined),
  },
}));

vi.mock('@/services/thread', () => ({
  threadService: {
    createThread: vi.fn(async (params: any) => params.id),
    getThreads: vi.fn(async () => []),
    updateThread: vi.fn(),
  },
}));

const mockStartSession = vi.fn();
const mockSendPrompt = vi.fn();
vi.mock('@/services/electron/heterogeneousAgent', () => ({
  heterogeneousAgentService: {
    cancelSession: vi.fn(async () => undefined),
    getClaudeCodeIdentity: vi.fn(async () => null),
    getCodexQuota: vi.fn(async () => null),
    getSessionInfo: vi.fn(async () => ({})),
    sendPrompt: (...args: any[]) => mockSendPrompt(...args),
    startSession: (...args: any[]) => mockStartSession(...args),
    stopSession: vi.fn(async () => undefined),
  },
}));

// Unmocked, account routing, the usage ledger and the run fee fire real trpc fetches.
vi.mock('../transports/hetero/localRunFee', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  claimLocalRunFee: async () => undefined,
}));
vi.mock('@/services/agentQuota', () => ({
  agentQuotaService: {
    recordUsage: vi.fn(async () => undefined),
    selectAccountForAgent: vi.fn(async () => null),
  },
}));

vi.mock('../transports/gateway/gatewayEventHandler', () => ({
  createGatewayEventHandler: vi.fn(() => vi.fn()),
}));

/** The `<lobehub_run>` block a run with `defaultParams` closes its turn context with. */
const RUN_IDENTITY = formatRunIdentityContext({ agentId: 'agent-1', topicId: 'topic-1' })!;
const withRunIdentity = (context: string) => `${context}\n\n${RUN_IDENTITY}`;

beforeEach(() => {
  vi.clearAllMocks();
  const ipc = setupIpcCapture();
  mockStartSession.mockImplementation(async (params: any) => {
    ipc.setAgentType('ipc-sess-1', params.agentType ?? 'claude-code');
    return { sessionId: 'ipc-sess-1' };
  });
  mockSendPrompt.mockResolvedValue(undefined);
});

afterEach(() => {
  delete (globalThis as any).window;
});

describe('heterogeneousAgentExecutor system context', () => {
  it("names the run's topic, agent and workspace with the ids the spawn exports", async () => {
    // ROOT CAUSE:
    // The spawn exported LOBEHUB_TOPIC_ID / LOBEHUB_AGENT_ID / LOBEHUB_WORKSPACE_ID,
    // but no turn named them, so the agent could not say where it was without a tool.
    const store = createMockStore();

    await executeHeterogeneousAgent(
      vi.fn(() => store),
      { ...defaultParams, workspaceId: 'ws-1' },
    );

    const { agentId, systemContext, topicId, workspaceId } = mockSendPrompt.mock.calls[0][0];
    expect(systemContext).toBe(formatRunIdentityContext({ agentId, topicId, workspaceId }));
    expect(systemContext).toContain(
      '<lobehub_run topic_id="topic-1" agent_id="agent-1" workspace_id="ws-1" />',
    );
  });

  it('should not inject local workspace context into native sessions', async () => {
    const store = createMockStore();
    const get = vi.fn(() => store);
    const params = {
      ...defaultParams,
      heterogeneousProvider: {
        command: 'codex',
        systemContext: 'Follow the agent rules.',
        type: 'codex' as const,
      },
      workingDirectory: '/Users/me/repo',
    };

    await executeHeterogeneousAgent(get, params);

    expect(mockSendPrompt.mock.calls[0][0].systemContext).toBe(
      withRunIdentity('Follow the agent rules.'),
    );

    await executeHeterogeneousAgent(get, {
      ...params,
      resumeSessionId: 'codex-thread-existing',
    });

    const resumedSystemContext = mockSendPrompt.mock.calls[1][0].systemContext;
    expect(resumedSystemContext).toBe(withRunIdentity('Follow the agent rules.'));
    expect(resumedSystemContext).not.toContain('## Workspace');
    expect(resumedSystemContext).not.toContain('/Users/me/repo');
  });

  describe('edited topic replay', () => {
    // Copied ancestry of an edited Codex topic: a tool round, then the edited prompt
    // and this run's placeholder. The projected tool row cannot be restored here.
    const editedRows = [
      { content: 'Original question', id: 'u0', role: 'user' },
      { content: '', id: 'a0', parentId: 'u0', role: 'assistant', tools: [{ id: 'call-1' }] },
      { content: '', id: 't0', parentId: 'a0', payloadOmitted: true, role: 'tool' },
      { content: 'Original answer', id: 'a1', parentId: 't0', role: 'assistant' },
      { content: 'test prompt', id: 'u1', parentId: 'a1', role: 'user' },
      { content: '...', id: 'ast-initial', parentId: 'u1', role: 'assistant' },
    ];
    const storeWith = (metadata: Record<string, unknown>) =>
      createMockStore({
        dbMessagesMap: { 'main_agent-1_topic-1': editedRows },
        topicDataMap: { 'agent-1__main': { items: [{ id: 'topic-1', metadata }] } },
      });
    const codexParams = {
      ...defaultParams,
      heterogeneousProvider: { command: 'codex', type: 'codex' as const },
    };

    it('replays the copied ancestry when an edited topic starts without a native session', async () => {
      // ROOT CAUSE:
      // The edited topic copies history into the database but has no native
      // session, so the local CLI started blank and lost the conversation.
      const store = storeWith({ editedFrom: { messageId: 'u-source', topicId: 'source' } });

      await executeHeterogeneousAgent(
        vi.fn(() => store),
        codexParams,
      );

      expect(mockSendPrompt.mock.calls[0][0].systemContext).toBe(
        withRunIdentity(
          [
            '<previous_conversation>',
            '<user>\nOriginal question\n</user>',
            '<assistant>\nOriginal answer\n</assistant>',
            '</previous_conversation>',
          ].join('\n'),
        ),
      );
    });

    it('does not replay once the edited topic has its own native session', async () => {
      const store = storeWith({ editedFrom: { messageId: 'u-source', topicId: 'source' } });

      await executeHeterogeneousAgent(
        vi.fn(() => store),
        { ...codexParams, resumeSessionId: 'codex-thread-1' },
      );

      expect(mockSendPrompt.mock.calls[0][0].systemContext).toBe(RUN_IDENTITY);
    });

    it.each([
      ['codex', codexParams],
      ['claude-code', defaultParams],
    ])(
      'leaves an ordinary fresh %s session without replay, even with an unrestorable tool row',
      async (_type, params) => {
        // A fresh session in an ordinary topic (new topic, cwd-change reset) keeps
        // canary behavior: no history replay, no tool-payload restore, no throw.
        const store = storeWith({});

        await executeHeterogeneousAgent(
          vi.fn(() => store),
          params,
        );

        expect(mockSendPrompt).toHaveBeenCalledTimes(1);
        expect(mockSendPrompt.mock.calls[0][0].systemContext).toBe(RUN_IDENTITY);
      },
    );
  });
});
