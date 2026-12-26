/**
 * The first local run on a machine a topic was moved to, or in a directory it
 * never ran in on this machine, restores its context.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { executeHeterogeneousAgent } from '../transports/hetero/heterogeneousAgentExecutor';
import {
  ccInit,
  createMockStore,
  defaultParams,
  flush,
  setupIpcCapture,
} from './heterogeneousAgentExecutor.testUtils';

const mockSendPrompt = vi.fn();
const mockStartSession = vi.fn();

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { info: vi.fn() },
}));

vi.mock('@/services/message', () => ({
  messageService: {
    batchMutate: vi.fn(async (operations: any[]) =>
      operations.map((operation) => ({ id: operation.id, success: true })),
    ),
    createMessage: vi.fn(async (params: any) => ({ id: params.id ?? 'created' })),
    getMessages: vi.fn(async () => []),
    getToolResultPayloads: vi.fn(async () => []),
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

// The conversation so far, then this run's prompt and placeholder.
const rows = [
  { content: 'Fix the build on my laptop', id: 'u0', role: 'user' },
  { content: 'Patched src/build.ts', id: 'a0', parentId: 'u0', role: 'assistant' },
  { content: 'test prompt', id: 'u1', parentId: 'a0', role: 'user' },
  { content: '...', id: 'ast-initial', parentId: 'u1', role: 'assistant' },
];
const movedFromA = {
  boundDeviceId: 'device-b',
  heteroSessionCarryover: {
    fromDeviceId: 'device-a',
    heteroSessionId: 'thread-on-a',
    workingDirectory: '/Users/me/repo',
  },
};
const storeWith = (metadata: Record<string, unknown>) =>
  createMockStore({
    dbMessagesMap: { 'main_agent-1_topic-1': rows },
    topicDataMap: { 'agent-1__main': { items: [{ id: 'topic-1', metadata }] } },
  });

describe('heterogeneousAgentExecutor after a machine move', () => {
  let ipc: ReturnType<typeof setupIpcCapture>;

  beforeEach(() => {
    vi.clearAllMocks();
    ipc = setupIpcCapture();
    mockStartSession.mockImplementation(async (params: any) => {
      ipc.setAgentType('ipc-sess-1', params.agentType ?? 'claude-code');
      return { sessionId: 'ipc-sess-1' };
    });
    mockSendPrompt.mockResolvedValue(undefined);
  });

  afterEach(() => {
    delete (globalThis as any).window;
  });

  // A fresh session on the new machine would otherwise start with no history.
  it('hands an agent that cannot resume the moved session the recent turns', async () => {
    await executeHeterogeneousAgent(() => storeWith(movedFromA), {
      ...defaultParams,
      heterogeneousProvider: { command: 'codex', type: 'codex' },
    });

    expect(mockSendPrompt.mock.calls[0][0].systemContext).toBe(
      [
        '<previous_conversation>',
        '<user>\nFix the build on my laptop\n</user>',
        '<assistant>\nPatched src/build.ts\n</assistant>',
        '</previous_conversation>',
      ].join('\n'),
    );
  });

  it('rebuilds the moved Claude Code session from the conversation instead of replaying text', async () => {
    await executeHeterogeneousAgent(() => storeWith(movedFromA), {
      ...defaultParams,
      resumeSessionId: 'cc-on-a',
    });

    const prompt = mockSendPrompt.mock.calls[0][0];
    expect(prompt.systemContext).toBeUndefined();
    expect(prompt.resumeReplayMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ content: 'Fix the build on my laptop', role: 'user' }),
        expect.objectContaining({ content: 'Patched src/build.ts', role: 'assistant' }),
      ]),
    );
  });

  it("spends the carryover once the new machine's session id is saved", async () => {
    const store = storeWith(movedFromA);
    let resolvePrompt!: () => void;
    mockSendPrompt.mockReturnValue(new Promise<void>((resolve) => (resolvePrompt = resolve)));

    const run = executeHeterogeneousAgent(() => store, defaultParams);
    await flush();
    ipc.emitRawLine('ipc-sess-1', ccInit('cc-on-b'));
    await flush();
    ipc.emitComplete('ipc-sess-1');
    resolvePrompt();
    await run;
    await flush();

    const persisted = store.updateTopicMetadata.mock.calls.find(
      ([, patch]: [string, Record<string, unknown>]) => patch.heteroSessionId === 'cc-on-b',
    );
    expect(persisted?.[1]).toHaveProperty('heteroSessionCarryover', undefined);
  });
});

describe('heterogeneousAgentExecutor after a directory switch on the same machine', () => {
  let ipc: ReturnType<typeof setupIpcCapture>;

  // Ran in /repo, then the picker switched the topic to /worktree-b.
  const switched = {
    heteroSessionIdByWorkingDirectory: { '/Users/me/repo': 'thread-in-repo' },
    workingDirectory: '/Users/me/worktree-b',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    ipc = setupIpcCapture();
    mockStartSession.mockImplementation(async (params: any) => {
      ipc.setAgentType('ipc-sess-1', params.agentType ?? 'claude-code');
      return { sessionId: 'ipc-sess-1' };
    });
    mockSendPrompt.mockResolvedValue(undefined);
  });

  afterEach(() => {
    delete (globalThis as any).window;
  });

  it('hands an agent starting fresh in the new directory the recent turns', async () => {
    await executeHeterogeneousAgent(() => storeWith(switched), {
      ...defaultParams,
      heterogeneousProvider: { command: 'codex', type: 'codex' },
      workingDirectory: '/Users/me/worktree-b',
    });

    expect(mockSendPrompt.mock.calls[0][0].systemContext).toContain(
      '<user>\nFix the build on my laptop\n</user>',
    );
  });

  it('adds no copied history once the directory has a session of its own', async () => {
    await executeHeterogeneousAgent(
      () =>
        storeWith({
          ...switched,
          heteroSessionIdByWorkingDirectory: {
            ...switched.heteroSessionIdByWorkingDirectory,
            '/Users/me/worktree-b': 'thread-in-b',
          },
        }),
      {
        ...defaultParams,
        heterogeneousProvider: { command: 'codex', type: 'codex' },
        workingDirectory: '/Users/me/worktree-b',
      },
    );

    expect(mockSendPrompt.mock.calls[0][0].systemContext ?? '').not.toContain(
      '<previous_conversation>',
    );
  });
});
