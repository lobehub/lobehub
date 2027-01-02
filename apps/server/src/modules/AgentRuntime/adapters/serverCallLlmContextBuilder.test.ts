import type { AgentState, AgentWorldSnapshot, CallLLMPayload } from '@lobechat/agent-runtime';
import { CloudSandboxIdentifier } from '@lobechat/builtin-tool-cloud-sandbox';
import { ChannelApiName, ChannelIdentifier } from '@lobechat/const';
import type { ResolvedToolSet } from '@lobechat/context-engine';
import type { ContextReplaySnapshot } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentDocumentModel } from '@/database/models/agentDocuments';

import type { RuntimeExecutorContext } from '../context';
import { buildServerCallLlmContext } from './serverCallLlmContextBuilder';
import type { ServerCallLlmTooling } from './serverCallLlmTooling';

const queryAgentsMock = vi.hoisted(() => vi.fn());
const getInfoForAIGenerationMock = vi.hoisted(() => vi.fn());
const getUserSettingsMock = vi.hoisted(() => vi.fn());
const resolveServerCallLlmContextHintsMock = vi.hoisted(() => vi.fn());
const parseFileMock = vi.hoisted(() => vi.fn());
const documentServiceCtorMock = vi.hoisted(() => vi.fn());
const serverMessagesEngineMock = vi.hoisted(() => vi.fn());
const marketCredsListMock = vi.hoisted(() => vi.fn());
const workspaceFindByIdMock = vi.hoisted(() => vi.fn());
const runContextGetMock = vi.hoisted(() => vi.fn());
const resolveSandboxSessionConfigMock = vi.hoisted(() => vi.fn());
const sandboxContextGetMock = vi.hoisted(() => vi.fn());
const loadContextReplaysMock = vi.hoisted(() => vi.fn());
const topicFindByIdMock = vi.hoisted(() => vi.fn());
const getCurrentExecutionBindingMock = vi.hoisted(() => vi.fn());

vi.mock('@/database/models/agent', () => ({
  AgentModel: class {
    queryAgents = queryAgentsMock;
  },
}));

vi.mock('@/database/models/user', () => ({
  UserModel: class {
    static getInfoForAIGeneration = getInfoForAIGenerationMock;
    getUserSettings = getUserSettingsMock;
  },
}));

vi.mock('@/database/models/workspace', () => ({
  WorkspaceModel: class {
    findById = workspaceFindByIdMock;
  },
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    findById = topicFindByIdMock;
  },
}));

vi.mock('@/server/services/contextReplay/toolDispatch', () => ({
  getCurrentExecutionBinding: getCurrentExecutionBindingMock,
}));

vi.mock('@/envs/app', () => ({
  appEnv: { APP_URL: 'https://app.lobehub.com' },
}));

vi.mock('@/server/services/market', () => ({
  MarketService: class {
    market = {
      creds: { list: marketCredsListMock },
      organizations: { creds: () => ({ list: marketCredsListMock }) },
    };
  },
}));

vi.mock('@/config/composio', () => ({
  composioEnv: { COMPOSIO_API_KEY: undefined },
}));

vi.mock('@/server/services/knowledgeBaseAccess', () => ({
  getRestrictedKnowledgeBaseIds: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/server/services/document', () => ({
  // Constructible on purpose: the resolver does `new DocumentService(db, userId, workspaceId)`.
  DocumentService: class {
    constructor(...args: unknown[]) {
      documentServiceCtorMock(...args);
    }
    parseFile = parseFileMock;
  },
}));

vi.mock('@/server/services/redis', () => ({
  redisService: {
    agentRunContext: { get: runContextGetMock },
    sandboxContext: { get: sandboxContextGetMock, set: vi.fn() },
  },
}));

vi.mock('@/server/services/contextReplay', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadContextReplays: loadContextReplaysMock,
}));

vi.mock('@/server/services/sandbox', () => ({
  resolveSandboxSessionConfig: resolveSandboxSessionConfigMock,
}));

vi.mock('./serverCallLlmContextHints', () => ({
  resolveServerCallLlmContextHints: resolveServerCallLlmContextHintsMock,
}));

vi.mock('@/server/modules/Mecha/ContextEngineering', () => ({
  serverMessagesEngine: serverMessagesEngineMock,
}));

const createCtx = (overrides: Partial<RuntimeExecutorContext> = {}): RuntimeExecutorContext =>
  ({
    messageModel: {} as RuntimeExecutorContext['messageModel'],
    operationId: 'operation-1',
    serverDB: {} as RuntimeExecutorContext['serverDB'],
    stepIndex: 0,
    streamManager: {} as RuntimeExecutorContext['streamManager'],
    toolExecutionService: {} as RuntimeExecutorContext['toolExecutionService'],
    userId: 'creator-1',
    ...overrides,
  }) satisfies RuntimeExecutorContext;

const llmPayload = { messages: [] } as unknown as CallLLMPayload;
const agent = {
  chatConfig: {},
  files: [],
  knowledgeBases: [],
} as unknown as AgentWorldSnapshot['agent'];
const createState = (overrides: Partial<AgentState> = {}): AgentState =>
  ({ metadata: {}, world: { agent }, ...overrides }) as unknown as AgentState;
const state = createState();
const tooling = {
  resolved: {
    enabledToolIds: [],
    manifestMap: {},
    promptManifestMap: {},
    sourceMap: {},
    tools: [],
  } as ResolvedToolSet,
} as unknown as ServerCallLlmTooling;

beforeEach(() => {
  vi.clearAllMocks();
  topicFindByIdMock.mockReset();
  getCurrentExecutionBindingMock
    .mockReset()
    .mockResolvedValue({ agentDeviceId: null, topicDeviceId: null });
  queryAgentsMock.mockResolvedValue([{ id: 'other-agent', name: 'Coder', title: 'Coding helper' }]);

  getInfoForAIGenerationMock.mockResolvedValue({
    preferredReplyLanguage: 'en-US',
    userName: 'Some Name',
  });
  getUserSettingsMock.mockResolvedValue({});
  marketCredsListMock.mockResolvedValue({ data: [] });
  workspaceFindByIdMock.mockResolvedValue(undefined);
  runContextGetMock.mockResolvedValue(undefined);
  resolveSandboxSessionConfigMock.mockResolvedValue({ claim: null, mode: 'ephemeral' });
  sandboxContextGetMock.mockResolvedValue(undefined);
  serverMessagesEngineMock.mockResolvedValue({ messages: [], metadata: {} });
  resolveServerCallLlmContextHintsMock.mockResolvedValue({
    capabilities: {
      isCanUseAudio: () => false,
      isCanUseFC: () => false,
      isCanUseVideo: () => false,
      isCanUseVision: () => false,
    },
    messagesForContext: [],
    shouldReplayAssistantReasoning: false,
  });
});

/**
 * Covers the executor-context to engine-input link. Every failure this feature
 * has had was a name dropped from an explicit field list rather than broken
 * logic, and each one was silent: the injectors kept working, they just never
 * received anything. So each link gets an assertion of its own.
 */
describe('buildServerCallLlmContext - system-message context reaches the engine', () => {
  it.each(['channel', 'user'])(
    'scopes unsolicited agent inventory for %s runs',
    async (trigger) => {
      await buildServerCallLlmContext({
        ctx: createCtx(),
        llmPayload,
        model: 'gpt-4',
        provider: 'openai',
        state: createState({ origin: { agentId: 'self-agent', trigger } }),
        tooling,
      });

      const context = serverMessagesEngineMock.mock.calls[0][0].agentManagementContext;
      expect(context.currentAgent.id).toBe('self-agent');
      if (trigger === 'channel') {
        expect(queryAgentsMock).not.toHaveBeenCalled();
        expect(context.availableAgents).toBeUndefined();
      } else {
        expect(context.availableAgents).toEqual([
          { id: 'other-agent', name: 'Coder', title: 'Coding helper', description: undefined },
        ]);
      }
    },
  );

  it.each([
    ['channel', false],
    ['agent_share', false],
    ['user', true],
  ])('sets inline visuals for %s runs to %s', async (trigger, inlineVisuals) => {
    await buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({ origin: { agentId: 'self-agent', trigger } }),
      tooling,
    });

    expect(serverMessagesEngineMock.mock.calls[0][0].inlineVisuals).toBe(inlineVisuals);
  });

  it('leaves agent files and knowledge bases the caller cannot see out of the knowledge', async () => {
    const knowledgeBases = [
      { enabled: true, id: 'kb-visible', name: 'Visible KB' },
      { enabled: true, id: null, name: null },
    ];
    const files = [
      { content: 'Visible body', enabled: true, id: 'file-visible', name: 'visible.md' },
      { content: null, enabled: true, id: null, name: null },
      { content: 'Disabled body', enabled: false, id: 'file-disabled', name: 'disabled.md' },
    ];

    await buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({
        world: {
          agent: { ...agent, files, knowledgeBases } as unknown as AgentWorldSnapshot['agent'],
        },
      }),
      tooling,
    });

    expect(serverMessagesEngineMock.mock.calls[0][0].knowledge).toEqual({
      fileContents: [
        {
          content: 'Visible body',
          fileId: 'file-visible',
          filename: 'visible.md',
          originalChars: undefined,
        },
      ],
      knowledgeBases: [{ id: 'kb-visible', name: 'Visible KB' }],
    });
  });

  it.each([
    ['a group', { isDirectMessage: false }, ['file-open']],
    ['a direct message of the owner', { isDirectMessage: true }, ['file-open', 'file-private']],
  ])('sends the attached files %s may use', async (_, conversation, expected) => {
    const listHidden = vi
      .spyOn(AgentDocumentModel.prototype, 'listHiddenDocumentIds')
      .mockImplementation(async function (this: any) {
        return this.ctx.documentAccessScope.excludePrivate ? ['file-private'] : [];
      });
    const files = ['file-open', 'file-private'].map((id) => ({
      content: id,
      enabled: true,
      id,
      name: id,
    }));

    await buildServerCallLlmContext({
      ctx: createCtx({
        botContext: {
          applicationId: 'app',
          isOwner: true,
          platform: 'feishu',
          platformThreadId: 'thread',
          senderExternalUserId: 'owner',
          ...conversation,
        },
      }),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({
        world: { agent: { ...agent, files } as unknown as AgentWorldSnapshot['agent'] },
      }),
      tooling,
    });

    const { fileContents } = serverMessagesEngineMock.mock.calls[0][0].knowledge;
    expect(fileContents.map(({ fileId }: { fileId: string }) => fileId)).toEqual(expected);
    listHidden.mockRestore();
  });

  it('forwards the project instructions off the world snapshot', async () => {
    const projectInstructions = [{ content: 'Use bun.', source: 'AGENTS.md' }];

    await buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({ world: { agent, projectInstructions } }),
      tooling,
    });

    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectInstructions }),
    );
  });

  it('forwards the user input template off the agent chat config', async () => {
    await buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({
        world: {
          agent: {
            ...agent,
            chatConfig: { inputTemplate: 'PREPROCESSED: {{text}}' },
          } as unknown as AgentWorldSnapshot['agent'],
        },
      }),
      tooling,
    });

    // The client path has always fed this into the engine (`chatConfig.inputTemplate`);
    // the server builder dropped it, so Gateway runs skipped the user's preprocessing.
    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.objectContaining({ inputTemplate: 'PREPROCESSED: {{text}}' }),
    );
  });

  it('forwards the connector ownership note off the world snapshot', async () => {
    await buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({
        world: { agent, connectorOwnershipNote: 'Gmail runs on Alice’s account.' },
      }),
      tooling,
    });

    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.objectContaining({ connectorOwnershipNote: 'Gmail runs on Alice’s account.' }),
    );
  });
});

describe('buildServerCallLlmContext - {{username}}/{{language}} placeholder source', () => {
  it('resolves user info from the creator when the run is not a share-visitor run', async () => {
    await buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state,
      tooling,
    });

    expect(getInfoForAIGenerationMock).toHaveBeenCalledWith(expect.anything(), 'creator-1');
    expect(serverMessagesEngineMock.mock.calls[0][0].additionalVariables.username).toBe(
      'Some Name',
    );
  });

  it('resolves user info from the VISITOR, not the creator, on a share-visitor run', async () => {
    await buildServerCallLlmContext({
      ctx: createCtx({
        agentShareVisitor: {
          agentId: 'agent-1',
          shareId: 'share-1',
          visitorUserId: 'visitor-1',
        },
      }),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state,
      tooling,
    });

    expect(getInfoForAIGenerationMock).toHaveBeenCalledWith(expect.anything(), 'visitor-1');
    expect(getInfoForAIGenerationMock).not.toHaveBeenCalledWith(expect.anything(), 'creator-1');
  });
});

describe('buildServerCallLlmContext - workspace context', () => {
  it('injects the app origin and workspace slug when the run is workspace-scoped', async () => {
    workspaceFindByIdMock.mockResolvedValue({
      id: 'workspace-1',
      name: 'LobeHub Team',
      slug: 'lobehub',
    });

    await buildServerCallLlmContext({
      ctx: createCtx({ workspaceId: 'workspace-1' }),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state,
      tooling,
    });

    expect(workspaceFindByIdMock).toHaveBeenCalledWith('workspace-1');
    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceContext: {
          appUrl: 'https://app.lobehub.com',
          workspace: { slug: 'lobehub' },
        },
      }),
    );
  });

  it('prefers the workspace recorded on the operation state over the executor context', async () => {
    workspaceFindByIdMock.mockResolvedValue({ id: 'workspace-2', name: 'Acme', slug: 'acme' });

    await buildServerCallLlmContext({
      ctx: createCtx({ workspaceId: 'workspace-1' }),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({ origin: { workspaceId: 'workspace-2' } }),
      tooling,
    });

    expect(workspaceFindByIdMock).toHaveBeenCalledWith('workspace-2');
    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceContext: {
          appUrl: 'https://app.lobehub.com',
          workspace: { slug: 'acme' },
        },
      }),
    );
  });

  it('injects the personal-space origin only when the run has no workspace', async () => {
    await buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state,
      tooling,
    });

    expect(workspaceFindByIdMock).not.toHaveBeenCalled();
    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceContext: { appUrl: 'https://app.lobehub.com' } }),
    );
  });

  it('skips the block on a personal-scoped share-visitor run too', async () => {
    await buildServerCallLlmContext({
      ctx: createCtx({
        agentShareVisitor: { agentId: 'agent-1', shareId: 'share-1', visitorUserId: 'visitor-1' },
      }),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state,
      tooling,
    });

    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ workspaceContext: expect.anything() }),
    );
  });

  it('skips the block entirely on a share-visitor run even when the run is workspace-scoped', async () => {
    workspaceFindByIdMock.mockResolvedValue({ id: 'workspace-1', name: 'Secret', slug: 'secret' });

    await buildServerCallLlmContext({
      ctx: createCtx({
        agentShareVisitor: { agentId: 'agent-1', shareId: 'share-1', visitorUserId: 'visitor-1' },
        workspaceId: 'workspace-1',
      }),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state,
      tooling,
    });

    expect(workspaceFindByIdMock).not.toHaveBeenCalled();
    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ workspaceContext: expect.anything() }),
    );
  });

  it('skips the block when the workspace lookup fails, instead of claiming the personal space', async () => {
    workspaceFindByIdMock.mockRejectedValue(new Error('db down'));

    await buildServerCallLlmContext({
      ctx: createCtx({ workspaceId: 'workspace-1' }),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state,
      tooling,
    });

    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ workspaceContext: expect.anything() }),
    );
  });
});

/**
 * The knowledge-file hydration is the one place this builder does I/O on the
 * way to the engine, so the boundary is tested through the real builder and
 * resolver with only DocumentService mocked: a helper test alone cannot show
 * that the parsed content reaches `serverMessagesEngine`, nor that the parse
 * is awaited before the engine runs.
 */
describe('buildServerCallLlmContext - knowledge files reach the engine parsed', () => {
  const unparsedFile = { content: null, enabled: true, id: 'file-1', name: 'setup.md' };
  const agentWithFile = {
    ...agent,
    files: [unparsedFile],
  } as unknown as AgentWorldSnapshot['agent'];

  it.each([
    {
      context: {
        botContext: {
          applicationId: 'app',
          isDirectMessage: false,
          isOwner: true,
          platform: 'feishu',
          platformThreadId: 'thread',
          senderExternalUserId: 'owner',
        },
      },
      scope: { excludePrivate: true, type: 'ordinary' },
      surface: 'a group',
    },
    {
      context: {
        agentShareVisitor: { agentId: 'agent-1', shareId: 'share-1', visitorUserId: 'visitor-1' },
      },
      scope: {
        shareId: 'share-1',
        topicId: 'topic-1',
        type: 'agentShare',
        visitorUserId: 'visitor-1',
      },
      surface: 'a share visitor',
    },
  ])('neither parses nor sends files hidden from $surface', async ({ context, scope }) => {
    parseFileMock.mockResolvedValue({ content: 'private text' });
    const listHidden = vi
      .spyOn(AgentDocumentModel.prototype, 'listHiddenDocumentIds')
      .mockResolvedValue(['private', 'cached-private']);
    const files = [
      { ...unparsedFile, id: 'private' },
      { ...unparsedFile, content: 'secret', id: 'cached-private' },
      { ...unparsedFile, id: null },
    ];

    try {
      await buildServerCallLlmContext({
        ctx: createCtx({ ...context, topicId: 'topic-1', workspaceId: 'executor' }),
        llmPayload,
        model: 'gpt-4',
        provider: 'openai',
        state: createState({
          origin: { agentId: 'agent-1', workspaceId: 'operation' },
          world: { agent: { ...agent, files } as unknown as AgentWorldSnapshot['agent'] },
        }),
        tooling,
      });

      if (scope.type === 'agentShare') {
        expect(listHidden).not.toHaveBeenCalled();
      } else {
        expect(listHidden).toHaveBeenCalledWith(['private', 'cached-private'], 'agent-1');
        expect(listHidden.mock.contexts[0]).toMatchObject({
          ctx: { documentAccessScope: scope, userId: 'creator-1', workspaceId: 'operation' },
        });
      }
      expect(parseFileMock).not.toHaveBeenCalled();
      expect(serverMessagesEngineMock.mock.calls[0][0].knowledge.fileContents).toEqual([]);
    } finally {
      listHidden.mockRestore();
    }
  });

  it.each([true, false])(
    'waits for the on-demand parse before returning engine input (assemble=%s)',
    async (assemble) => {
      let releaseParse: (value: { content: string }) => void = () => {};
      parseFileMock.mockReturnValue(
        new Promise<{ content: string }>((resolve) => {
          releaseParse = resolve;
        }),
      );

      const pending = buildServerCallLlmContext({
        assemble,
        ctx: createCtx(),
        llmPayload,
        model: 'gpt-4',
        provider: 'openai',
        state: createState({ world: { agent: agentWithFile } }),
        tooling,
      });

      // The engine must not run while the parse is outstanding.
      await vi.waitFor(() =>
        expect(parseFileMock).toHaveBeenCalledWith('file-1', undefined, { automatic: true }),
      );
      expect(serverMessagesEngineMock).not.toHaveBeenCalled();

      releaseParse({ content: 'Project setup steps' });
      const result = await pending;
      expect(result.contextEngineInput?.knowledge?.fileContents).toEqual([
        { content: 'Project setup steps', fileId: 'file-1', filename: 'setup.md' },
      ]);
      if (assemble) {
        expect(serverMessagesEngineMock).toHaveBeenCalledWith(result.contextEngineInput);
      } else {
        expect(serverMessagesEngineMock).not.toHaveBeenCalled();
        expect(result.processedMessages).toEqual([]);
      }
    },
  );

  it('scopes the parse to the workspace recorded on the operation, not the executor', async () => {
    parseFileMock.mockResolvedValue({ content: 'parsed', metadata: { originalCharCount: 80_000 } });
    const ctx = createCtx({ workspaceId: 'workspace-1' });

    await buildServerCallLlmContext({
      ctx,
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({
        origin: { workspaceId: 'workspace-2' },
        world: { agent: agentWithFile },
      }),
      tooling,
    });

    expect(documentServiceCtorMock).toHaveBeenCalledWith(ctx.serverDB, 'creator-1', 'workspace-2');
    expect(serverMessagesEngineMock.mock.calls[0][0].knowledge.fileContents).toEqual([
      { content: 'parsed', fileId: 'file-1', filename: 'setup.md', originalChars: 80_000 },
    ]);
  });

  it('falls back to the executor workspace when the operation records none', async () => {
    parseFileMock.mockResolvedValue({ content: 'parsed' });
    const ctx = createCtx({ workspaceId: 'workspace-1' });

    await buildServerCallLlmContext({
      ctx,
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({ world: { agent: agentWithFile } }),
      tooling,
    });

    expect(documentServiceCtorMock).toHaveBeenCalledWith(ctx.serverDB, 'creator-1', 'workspace-1');
  });

  it('forwards a parse failure to the engine as the file error instead of an empty block', async () => {
    parseFileMock.mockRejectedValue(new Error('unsupported format'));

    await buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({ world: { agent: agentWithFile } }),
      tooling,
    });

    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.objectContaining({
        knowledge: expect.objectContaining({
          fileContents: [
            expect.objectContaining({
              content: '',
              error: 'The file is attached but its contents could not be extracted.',
              fileId: 'file-1',
            }),
          ],
        }),
      }),
    );
  });
});

describe('buildServerCallLlmContext - skill index snapshot', () => {
  it('passes snapshot rows as skillsConfig and delta notes as skillChanges into serverMessagesEngine', async () => {
    const pinnedSkillIndex = {
      notes: [
        {
          changes: [
            {
              description: 'Formats executive memos.',
              identifier: 'url-memo',
              kind: 'added' as const,
              name: 'q4-helper',
            },
          ],
          messageId: 'u2',
        },
      ],
      rows: [],
      takenAt: '2026-11-25T10:00:00.000Z',
    };

    await buildServerCallLlmContext({
      ctx: createCtx({ topicId: 'topic-1' }),
      llmPayload,
      model: 'claude-haiku-4-5',
      provider: 'anthropic',
      state: createState({
        binding: { skillIndex: pinnedSkillIndex },
        origin: { agentId: 'agent-1', topicId: 'topic-1' },
      }),
      tooling: {
        ...tooling,
        resolvedSkills: {
          enabledSkills: [
            {
              description: 'Formats executive memos.',
              identifier: 'url-memo',
              name: 'q4-helper',
            },
          ],
        },
      },
    });

    const engineInput = serverMessagesEngineMock.mock.calls[0][0];
    expect(engineInput.skillsConfig).toBeUndefined();
    expect(engineInput.skillChanges).toEqual({
      u2: [
        {
          description: 'Formats executive memos.',
          identifier: 'url-memo',
          kind: 'added',
          name: 'q4-helper',
        },
      ],
    });
  });
});

describe('buildServerCallLlmContext - run additional contexts', () => {
  const fragment = (tag: string) =>
    ({
      content: { text: tag, type: 'text' },
      placement: 'virtual_tail',
      presentation: 'tool_result',
      wrapper: { tag },
    }) as const;
  const build = (stateOverrides: Partial<AgentState>, payload = llmPayload) =>
    buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload: payload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState(stateOverrides),
      tooling,
    });
  const engineContexts = () => serverMessagesEngineMock.mock.calls[0][0].additionalContexts;

  it('never reads the context store for a run no caller can hand a context', async () => {
    await build({ origin: { trigger: 'user' } });
    expect(runContextGetMock).not.toHaveBeenCalled();
    expect(engineContexts()).toBeUndefined();
  });

  it('uses the context the run started with until a replacement arrives', async () => {
    await build({ additionalContexts: [fragment('canvas')] });
    expect(runContextGetMock).toHaveBeenCalledWith('operation-1');
    expect(engineContexts()).toEqual([fragment('canvas')]);
  });

  it('prefers the latest replacement, and appends what the step itself carries', async () => {
    runContextGetMock.mockResolvedValue([fragment('canvas_v2')]);
    await build({ additionalContexts: [fragment('canvas')] }, {
      ...llmPayload,
      additionalContexts: [fragment('graph_node')],
    } as CallLLMPayload);
    expect(engineContexts()).toEqual([fragment('canvas_v2'), fragment('graph_node')]);
  });

  it('reads a replacement on an API continuation that started without one', async () => {
    runContextGetMock.mockResolvedValue([fragment('canvas')]);
    await build({ origin: { trigger: 'api' } });
    expect(engineContexts()).toEqual([fragment('canvas')]);
  });
});

describe('buildServerCallLlmContext - cloud-sandbox prompt blocks stay on the snapshot', () => {
  const drive = { cwd: 'projects/site', mode: 'drive' as const };
  const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
  const sandboxTooling = {
    ...tooling,
    resolved: { ...tooling.resolved, enabledToolIds: [CloudSandboxIdentifier] },
  } as unknown as ServerCallLlmTooling;
  const build = (ctx: RuntimeExecutorContext, stateOverrides: Partial<AgentState> = {}) =>
    buildServerCallLlmContext({
      ctx,
      llmPayload,
      model: 'gemini',
      provider: 'google',
      state: createState({
        origin: { agentId: 'agent-1', topicId: 'topic-1' },
        ...stateOverrides,
      } as never),
      tooling: sandboxTooling,
    });
  const engineInput = () => serverMessagesEngineMock.mock.calls.at(-1)![0];
  const withMessages = (messages: unknown[]) =>
    resolveServerCallLlmContextHintsMock.mockResolvedValue({
      capabilities: {
        isCanUseAudio: () => false,
        isCanUseFC: () => false,
        isCanUseVideo: () => false,
        isCanUseVision: () => false,
      },
      messagesForContext: messages,
      shouldReplayAssistantReasoning: false,
    });

  it('keeps the system prompt on the pinned folder and notes the change at the tail when the folder is cleared mid-run', async () => {
    resolveSandboxSessionConfigMock.mockResolvedValue({ claim: {}, ...drive });
    const bindFirst = vi.fn();
    await build(createCtx({ bindSandboxContext: bindFirst }));
    const firstStepWorkspace = engineInput().additionalVariables.sandbox_workspace;
    expect(firstStepWorkspace).toContain('projects/site');
    const pinned = bindFirst.mock.calls[0][0];

    // The user clears the topic's folder while the run streams.
    resolveSandboxSessionConfigMock.mockResolvedValue({ claim: null, mode: 'ephemeral' });
    const bindSecond = vi.fn();
    await build(createCtx({ bindSandboxContext: bindSecond }), {
      binding: { sandboxContext: pinned },
    });

    expect(engineInput().additionalVariables.sandbox_workspace).toBe(firstStepWorkspace);
    expect(bindSecond).not.toHaveBeenCalled();
    expect(engineInput().additionalContexts).toEqual([
      expect.objectContaining({ placement: 'virtual_tail', wrapper: { tag: 'sandbox_changes' } }),
    ]);
  });

  it('continues the stored snapshot on the next warm turn and notes the change on its user message', async () => {
    sandboxContextGetMock.mockResolvedValue({
      placement: { notes: [], value: drive },
      takenAt: at(0),
    });
    resolveSandboxSessionConfigMock.mockResolvedValue({ claim: null, mode: 'ephemeral' });
    withMessages([
      { createdAt: at(0), id: 'u1', role: 'user' },
      { createdAt: at(1), id: 'a1', role: 'assistant' },
      { createdAt: at(2), id: 'u2', role: 'user' },
    ]);

    await build(createCtx());

    expect(engineInput().additionalVariables.sandbox_workspace).toContain('projects/site');
    expect(Object.keys(engineInput().sandboxChanges)).toEqual(['u2']);
    expect(engineInput().sandboxChanges.u2).toContain('Files created here are temporary');
    expect(engineInput().additionalContexts).toBeUndefined();
  });

  it('adds no note while the live placement matches the snapshot', async () => {
    resolveSandboxSessionConfigMock.mockResolvedValue({ claim: {}, ...drive });
    await build(createCtx(), {
      binding: { sandboxContext: { placement: { notes: [], value: drive }, takenAt: at(0) } },
    });

    expect(engineInput().additionalContexts).toBeUndefined();
    expect(engineInput().sandboxChanges).toBeUndefined();
  });
});

describe('buildServerCallLlmContext - Channel progress reminder', () => {
  const startedMinutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  const channelTooling = {
    ...tooling,
    resolved: {
      ...tooling.resolved,
      promptManifestMap: {
        [ChannelIdentifier]: {
          api: [{ name: ChannelApiName.postMessage, parameters: { properties: { progress: {} } } }],
        },
      },
    },
  } as unknown as ServerCallLlmTooling;
  const tailsOf = async (overrides: Partial<AgentState>) => {
    await buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload,
      model: 'gemini',
      provider: 'google',
      state: createState({ createdAt: startedMinutesAgo(6), ...overrides }),
      tooling: channelTooling,
    });
    const contexts = serverMessagesEngineMock.mock.calls.at(-1)![0].additionalContexts ?? [];
    return contexts.map(({ wrapper }: { wrapper: { tag: string } }) => wrapper.tag);
  };
  const channel = { agentId: 'agent-1', trigger: 'channel' } as AgentState['origin'];

  it('reminds a Channel run that has been silent for five minutes', async () => {
    expect(await tailsOf({ origin: channel })).toEqual(['progress_reminder']);
    expect(await tailsOf({ createdAt: startedMinutesAgo(4), origin: channel })).toEqual([]);
  });

  it('leaves other runs alone, a sub-agent and a run that is wrapping up included', async () => {
    expect(await tailsOf({ origin: { agentId: 'agent-1', trigger: 'chat' } as never })).toEqual([]);
    expect(
      await tailsOf({ origin: { ...channel, lineage: { isSubAgent: true } } as never }),
    ).toEqual([]);
    expect(await tailsOf({ forceFinish: true, origin: channel })).toEqual([]);
  });
});

describe('buildServerCallLlmContext - shared run topic read', () => {
  beforeEach(() => {
    loadContextReplaysMock.mockResolvedValue({
      invalidatedBy: [],
      snapshots: {},
      storeFailed: false,
    });
  });

  const buildForTopic = (overrides: Partial<RuntimeExecutorContext> = {}) =>
    buildServerCallLlmContext({
      contextReplay: { invocationId: 'inv-1' },
      ctx: createCtx({ topicId: 'topic-1', ...overrides }),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({ origin: { agentId: 'agent-1', topicId: 'topic-1' } }),
      tooling,
    });

  it('uses only visitor facts and never replays owner context for an isolated turn', async () => {
    getInfoForAIGenerationMock.mockResolvedValueOnce({
      preferredReplyLanguage: 'ja-JP',
      userName: 'Private Visitor Name',
    });
    await buildServerCallLlmContext({
      contextReplay: { invocationId: 'inv-1' },
      ctx: createCtx({ topicId: 'topic-1' }),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({
        origin: { agentId: 'agent-1', topicId: 'topic-1' },
        principal: { actor: { isolatedVisitorUserId: 'visitor-1' } },
      }),
      tooling,
    });
    expect(getInfoForAIGenerationMock).toHaveBeenCalledWith(expect.anything(), 'visitor-1');
    expect(serverMessagesEngineMock.mock.calls[0][0].additionalVariables.locale).toBe('ja-JP');
    expect(serverMessagesEngineMock.mock.calls[0][0].additionalVariables.username).toBe('');
    expect(getCurrentExecutionBindingMock).toHaveBeenCalledWith(
      expect.objectContaining({
        isolatedVisitorUserId: 'visitor-1',
        topicId: 'topic-1',
        userId: 'creator-1',
      }),
    );
    expect(queryAgentsMock).not.toHaveBeenCalled();
    expect(topicFindByIdMock).not.toHaveBeenCalled();
    expect(getUserSettingsMock).not.toHaveBeenCalled();
    expect(marketCredsListMock).not.toHaveBeenCalled();
    expect(loadContextReplaysMock).not.toHaveBeenCalled();
  });

  it.each(['committed replay', 'run binding', 'fresh replay', 'no replay'])(
    'disables isolated replay generation and persistence but checks live binding with %s',
    async (bindingSource) => {
      const snapshot: ContextReplaySnapshot = {
        changes: [],
        executionBinding: { agentDeviceId: 'owner-device', topicDeviceId: null },
        invocationId: 'inv-1',
        sessionKey: 'owner-session',
        sourceIds: [],
        version: 1,
      };
      // Even an unexpected engine snapshot must never reach the commit path.
      serverMessagesEngineMock.mockResolvedValueOnce({
        messages: [],
        metadata: { contextReplaySnapshot: snapshot },
      });
      const isolatedState = createState({
        ...(bindingSource === 'run binding' && {
          binding: { executionBinding: snapshot.executionBinding },
        }),
        origin: { agentId: 'agent-1', topicId: 'topic-1' },
        principal: { actor: { isolatedVisitorUserId: 'visitor-1' } },
      });

      const result = await buildServerCallLlmContext({
        contextReplay:
          bindingSource === 'no replay'
            ? undefined
            : {
                ...(bindingSource === 'committed replay' && { committedSnapshot: snapshot }),
                invocationId: 'inv-1',
              },
        ctx: createCtx({ topicId: 'topic-1' }),
        llmPayload,
        model: 'gpt-4',
        provider: 'openai',
        state: isolatedState,
        tooling,
      });

      expect(getCurrentExecutionBindingMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ isolatedVisitorUserId: 'visitor-1', topicId: 'topic-1' }),
      );
      expect(isolatedState.binding?.executionBinding).toEqual({
        agentDeviceId: null,
        topicDeviceId: null,
      });
      expect(loadContextReplaysMock).not.toHaveBeenCalled();
      expect(serverMessagesEngineMock.mock.calls[0][0]).not.toHaveProperty('contextReplay');
      expect(result).not.toHaveProperty('contextReplaySnapshot');
    },
  );

  it('keeps replay generation and snapshot persistence enabled for other runs', async () => {
    const snapshot: ContextReplaySnapshot = {
      changes: [],
      invocationId: 'inv-1',
      sessionKey: 'session-1',
      sourceIds: [],
      version: 1,
    };
    serverMessagesEngineMock.mockResolvedValueOnce({
      messages: [],
      metadata: { contextReplaySnapshot: snapshot },
    });

    const result = await buildForTopic();

    expect(loadContextReplaysMock).toHaveBeenCalledTimes(1);
    expect(serverMessagesEngineMock.mock.calls[0][0].contextReplay.invocationId).toBe('inv-1');
    expect(result.contextReplaySnapshot).toBe(snapshot);
  });

  it('shares one run topic read with execution binding resolution', async () => {
    topicFindByIdMock.mockResolvedValue({ id: 'topic-1' });

    await buildForTopic();

    expect(topicFindByIdMock).toHaveBeenCalledTimes(1);
    const bindingInput = getCurrentExecutionBindingMock.mock.calls[0][0];
    expect(bindingInput.topic).toEqual(expect.any(Function));
    await bindingInput.topic();
    expect(topicFindByIdMock).toHaveBeenCalledTimes(1);
  });

  it('reads the run topic again for a second request', async () => {
    topicFindByIdMock.mockResolvedValue({ id: 'topic-1' });

    await buildForTopic();
    await buildForTopic();

    expect(topicFindByIdMock).toHaveBeenCalledTimes(2);
  });

  it('does not share the topic with execution binding resolution for a share visitor', async () => {
    topicFindByIdMock.mockResolvedValue({ id: 'topic-1' });

    await buildForTopic({
      agentShareVisitor: { agentId: 'agent-1', shareId: 'share-1', visitorUserId: 'visitor-1' },
    });

    expect(getCurrentExecutionBindingMock.mock.calls[0][0].topic).toBeUndefined();
  });
});

describe('buildServerCallLlmContext - context replay history reset', () => {
  it('logs the reset with the run, the topic and masked sources, including those invalidated on load', async () => {
    loadContextReplaysMock.mockResolvedValue({
      invalidatedBy: ['file:owner_private_file'],
      snapshots: {},
      storeFailed: false,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await buildServerCallLlmContext({
      contextReplay: { invocationId: 'inv-1' },
      ctx: createCtx({ stepIndex: 3, workspaceId: 'ws-1' }),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({
        binding: {
          executionBinding: { agentDeviceId: null, topicDeviceId: null },
        },
        origin: { agentId: 'agent-1', topicId: 'topic-1' },
      } as never),
      tooling,
    });
    serverMessagesEngineMock.mock.calls[0][0].contextReplay.onHistoryReset({
      invalidatedSnapshots: 2,
      keptMessages: 1,
      requested: false,
      revokedSourceIds: ['file:'],
      totalMessages: 9,
    });

    const lines = warn.mock.calls.filter(([format]) =>
      String(format).includes('context replay invalidated'),
    );
    expect(lines).toHaveLength(1);
    const [, operationId, stepIndex, json] = lines[0];
    expect([operationId, stepIndex]).toEqual(['operation-1', 3]);
    expect(json).not.toContain('owner_private_file');
    expect(JSON.parse(json as string)).toEqual({
      agentId: 'agent-1',
      event: 'history_reset',
      invalidatedSnapshots: 2,
      keptMessages: 1,
      requested: false,
      sources: { 'file:': 1, 'file:(empty)': 1 },
      topicId: 'topic-1',
      totalMessages: 9,
      userId: 'creator-1',
      workspaceId: 'ws-1',
    });
    warn.mockRestore();
  });
});
