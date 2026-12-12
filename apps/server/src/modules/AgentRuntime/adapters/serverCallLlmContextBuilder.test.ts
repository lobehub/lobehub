import type { AgentState, AgentWorldSnapshot, CallLLMPayload } from '@lobechat/agent-runtime';
import { CloudSandboxIdentifier } from '@lobechat/builtin-tool-cloud-sandbox';
import type { ResolvedToolSet } from '@lobechat/context-engine';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

  it('waits for the on-demand parse and hands the parsed content to the engine', async () => {
    let releaseParse: (value: { content: string }) => void = () => {};
    parseFileMock.mockReturnValue(
      new Promise<{ content: string }>((resolve) => {
        releaseParse = resolve;
      }),
    );

    const pending = buildServerCallLlmContext({
      ctx: createCtx(),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      state: createState({ world: { agent: agentWithFile } }),
      tooling,
    });

    // Execution must have reached the parse before anything is asserted about
    // the engine; otherwise "not called yet" would also hold for a builder that
    // never parses at all.
    await vi.waitFor(() => expect(parseFileMock).toHaveBeenCalledWith('file-1'));
    expect(serverMessagesEngineMock).not.toHaveBeenCalled();

    releaseParse({ content: 'Project setup steps' });
    await pending;

    expect(serverMessagesEngineMock).toHaveBeenCalledWith(
      expect.objectContaining({
        knowledge: expect.objectContaining({
          fileContents: [
            { content: 'Project setup steps', fileId: 'file-1', filename: 'setup.md' },
          ],
        }),
      }),
    );
  });

  it('scopes the parse to the workspace recorded on the operation, not the executor', async () => {
    parseFileMock.mockResolvedValue({ content: 'parsed' });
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
