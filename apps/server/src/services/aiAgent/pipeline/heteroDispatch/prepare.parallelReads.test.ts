import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ViewedTaskContextModule from '../viewedTaskContext';
import { prepareHeteroRun } from './prepare';
import type { HeteroDispatchDeps } from './types';

const mocks = vi.hoisted(() => {
  /**
   * The required reads and the two best-effort reads all wait on one barrier
   * that opens only once every one of them has started. Run one after another,
   * the first waits for a barrier the rest never reach and the test times out.
   */
  const STAGE_COUNT = 5;
  const started: string[] = [];
  let openBarrier: () => void = () => {};
  let barrier = new Promise<void>((resolve) => {
    openBarrier = resolve;
  });
  const gated =
    <T>(stage: string, value: () => T) =>
    async () => {
      started.push(stage);
      if (started.length >= STAGE_COUNT) openBarrier();
      await barrier;
      return value();
    };

  const span = (name: string) => ({
    end: vi.fn(() => spans.ended.push(name)),
    setAttribute: vi.fn(),
    setStatus: vi.fn(() => spans.failed.push(name)),
  });
  const spans = { ended: [] as string[], failed: [] as string[] };

  return {
    buildHeteroExpertiseContext: vi.fn(),
    gated,
    getFullFileUrl: vi.fn(),
    getGoalGraph: vi.fn(),
    getResumeSessionId: vi.fn(),
    getThreadResumeSessionId: vi.fn(),
    reset: () => {
      started.length = 0;
      spans.ended.length = 0;
      spans.failed.length = 0;
      barrier = new Promise<void>((resolve) => {
        openBarrier = resolve;
      });
    },
    resolveInlineImages: vi.fn(),
    resolveSandboxSessionConfig: vi.fn(),
    signHeteroOperationJWT: vi.fn(),
    span,
    spans,
    started,
  };
});

vi.mock('@lobechat/observability-otel/modules/agent-runtime', () => ({
  tracer: {
    startActiveSpan: (name: string, fn: (span: unknown) => unknown) => fn(mocks.span(name)),
  },
}));

vi.mock('@/server/services/heterogeneousAgent', () => ({
  HeterogeneousAgentService: vi.fn().mockImplementation(function () {
    return {
      getHeterogeneousResumeSessionId: mocks.getResumeSessionId,
      getThreadResumeSessionId: mocks.getThreadResumeSessionId,
    };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { getFullFileUrl: mocks.getFullFileUrl };
  }),
}));

vi.mock('@/server/services/file/inlineImages', () => ({
  resolveInlineImages: mocks.resolveInlineImages,
}));

vi.mock('@/libs/trpc/utils/internalJwt', () => ({
  signHeteroOperationJWT: mocks.signHeteroOperationJWT,
}));

vi.mock('@/server/services/sandbox/session', () => ({
  resolveSandboxSessionConfig: mocks.resolveSandboxSessionConfig,
}));

vi.mock('../viewedTaskContext', async (importOriginal) => ({
  ...(await importOriginal<typeof ViewedTaskContextModule>()),
  buildViewedTaskContextPrompt: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/database/models/goalGraph', () => ({
  GoalGraphModel: vi.fn().mockImplementation(function () {
    return { getGraph: mocks.getGoalGraph };
  }),
}));

vi.mock('../projectContext', () => ({
  buildHeteroProjectContext: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./expertiseContext', () => ({
  buildHeteroExpertiseContext: mocks.buildHeteroExpertiseContext,
}));

vi.mock('../finalizeHeteroDispatchError', () => ({ finalizeHeteroDispatchError: vi.fn() }));

const createDeps = () => {
  const credsGet = vi.fn().mockResolvedValue({ plaintext: { access_token: 'gh-token' } });
  const marketService = {
    market: {
      creds: {
        get: credsGet,
        list: mocks.gated('github_token', () => ({ data: [{ id: 'cred-1', key: 'github' }] })),
      },
    },
  };
  const topicModel = {
    findById: vi.fn<() => Promise<{ metadata?: { repos?: string[] } }>>(
      mocks.gated('topic', () => ({ metadata: { repos: ['lobehub/lobehub'] } })),
    ),
  };
  const messageModel = {
    query: vi.fn<
      () => Promise<
        Array<{
          content: string;
          fileList?: Array<{ name: string; url: string }>;
          id: string;
          role: string;
        }>
      >
    >(
      mocks.gated('history', () => [
        { content: 'earlier question', id: 'm-1', role: 'user' },
        { content: 'earlier answer', id: 'm-2', role: 'assistant' },
      ]),
    ),
  };
  const deps = {
    bindTopicWorkingDirectory: vi.fn(),
    db: {} as any,
    getMarketService: vi.fn().mockResolvedValue(marketService),
    messageModel: messageModel as any,
    resolveDeviceWorkspaceId: vi.fn(),
    topicModel: topicModel as any,
    userId: 'user-1',
    withholdGatewayToken: false,
  } satisfies HeteroDispatchDeps;
  return { credsGet, deps, messageModel, topicModel };
};

const ctx = {
  agentConfig: { agencyConfig: {}, id: 'agent-1' },
  assistantMessageId: 'asst-1',
  prompt: 'hello',
  topicId: 'topic-1',
  trigger: 'chat',
  userMessageId: 'user-msg-1',
} as any;

const input = {
  heteroType: 'claude-code' as const,
  runAttachments: { audioList: [], fileList: [], imageList: [], videoList: [] },
  selfMessageIds: new Set<string>(),
};

const inSandbox = { runsInSandbox: Promise.resolve(true) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reset();
  mocks.getResumeSessionId.mockImplementation(mocks.gated('resume_session', () => undefined));
  mocks.signHeteroOperationJWT.mockImplementation(mocks.gated('sign_operation_jwt', () => 'jwt'));
  mocks.resolveSandboxSessionConfig.mockResolvedValue(undefined);
  mocks.resolveInlineImages.mockResolvedValue([]);
  mocks.buildHeteroExpertiseContext.mockResolvedValue(undefined);
});

describe('prepareHeteroRun — overlapping reads', () => {
  it('starts the resume, JWT, topic, GitHub and history reads together', async () => {
    const { credsGet, deps } = createDeps();

    const prepared = await prepareHeteroRun(deps, ctx, input, 'op-1', inSandbox);

    expect(mocks.started.toSorted()).toEqual(
      ['github_token', 'history', 'resume_session', 'sign_operation_jwt', 'topic'].toSorted(),
    );
    expect(credsGet).toHaveBeenCalledWith('cred-1', { decrypt: true });
    expect(prepared.heteroParams).toMatchObject({
      githubToken: 'gh-token',
      jwt: 'jwt',
      repos: ['lobehub/lobehub'],
    });
    expect(prepared.conversationHistory).toEqual([
      { content: 'earlier question', role: 'user' },
      { content: 'earlier answer', role: 'assistant' },
    ]);
    expect(mocks.resolveSandboxSessionConfig).toHaveBeenCalledTimes(1);
    // Every stage span closed, none marked failed.
    expect(mocks.spans.ended).toEqual(
      expect.arrayContaining([
        'hetero_dispatch github_token',
        'hetero_dispatch history',
        'hetero_dispatch resume_session',
        'hetero_dispatch sandbox_session',
        'hetero_dispatch sign_operation_jwt',
        'hetero_dispatch system_context',
        'hetero_dispatch topic',
      ]),
    );
    expect(mocks.spans.failed).toEqual([]);
  });

  // A sub-agent resumes its own session, never the topic's.
  it('resumes a sub-agent run from its isolation thread', async () => {
    const { deps } = createDeps();
    mocks.getThreadResumeSessionId.mockImplementation(
      mocks.gated('resume_session', () => 'cc-thread-sess'),
    );

    const prepared = await prepareHeteroRun(
      deps,
      { ...ctx, appContext: { isolationThread: true, threadId: 'thread-1' } },
      input,
      'op-1',
      inSandbox,
    );

    expect(mocks.getThreadResumeSessionId).toHaveBeenCalledWith('thread-1', 'topic-1');
    expect(mocks.getResumeSessionId).not.toHaveBeenCalled();
    expect(prepared.resumeSessionId).toBe('cc-thread-sess');
  });

  // A message the user sends in that thread later is an ordinary run: it has
  // the thread but not the spawn-time `isolationThread` flag. It still writes
  // its session to the thread, so it has to read it from there too.
  it('resumes a later message in the sub-agent thread from that thread', async () => {
    const { deps } = createDeps();
    mocks.getThreadResumeSessionId.mockImplementation(
      mocks.gated('resume_session', () => 'cc-thread-sess'),
    );

    const prepared = await prepareHeteroRun(
      deps,
      { ...ctx, appContext: { threadId: 'thread-1' } },
      input,
      'op-1',
      inSandbox,
    );

    expect(mocks.getThreadResumeSessionId).toHaveBeenCalledWith('thread-1', 'topic-1');
    expect(mocks.getResumeSessionId).not.toHaveBeenCalled();
    expect(prepared.resumeSessionId).toBe('cc-thread-sess');
  });

  it('keeps the best-effort reads best-effort when they fail', async () => {
    const { deps, messageModel, topicModel } = createDeps();
    deps.getMarketService.mockRejectedValue(new Error('market down'));
    messageModel.query.mockRejectedValue(new Error('db down'));
    topicModel.findById.mockResolvedValue({ metadata: {} });
    mocks.getResumeSessionId.mockResolvedValue(undefined);
    mocks.signHeteroOperationJWT.mockResolvedValue('jwt');

    const prepared = await prepareHeteroRun(deps, ctx, input, 'op-1', inSandbox);

    expect(prepared.heteroParams.githubToken).toBeUndefined();
    expect(prepared.conversationHistory).toBeUndefined();
    expect(prepared.heteroParams.jwt).toBe('jwt');
  });

  it('surfaces the JWT failure before a later topic failure and never places the sandbox', async () => {
    const { deps, topicModel } = createDeps();
    mocks.signHeteroOperationJWT.mockImplementation(async () => {
      // Fails last in time, but came first in the old sequence.
      await new Promise((resolve) => setTimeout(resolve, 10));
      throw new Error('kms unavailable');
    });
    topicModel.findById.mockRejectedValue(new Error('topic read failed'));
    mocks.getResumeSessionId.mockResolvedValue(undefined);

    await expect(prepareHeteroRun(deps, ctx, input, 'op-1', inSandbox)).rejects.toThrow(
      'Failed to sign operation JWT for hetero agent',
    );
    // The placement may create a drive folder: it waits for the required reads.
    expect(mocks.resolveSandboxSessionConfig).not.toHaveBeenCalled();
    // The failed stages still closed their spans and recorded the error.
    expect(mocks.spans.failed).toEqual(
      expect.arrayContaining(['hetero_dispatch sign_operation_jwt', 'hetero_dispatch topic']),
    );
    expect(mocks.spans.ended).toEqual(
      expect.arrayContaining(['hetero_dispatch sign_operation_jwt', 'hetero_dispatch topic']),
    );
  });

  it('keeps the text history when signing an unanswered attachment fails', async () => {
    const { deps, messageModel, topicModel } = createDeps();
    topicModel.findById.mockResolvedValue({ metadata: {} });
    deps.getMarketService.mockRejectedValue(new Error('market down'));
    mocks.getResumeSessionId.mockResolvedValue('session-1');
    mocks.signHeteroOperationJWT.mockResolvedValue('jwt');
    mocks.getFullFileUrl.mockRejectedValue(new Error('signing failed'));
    messageModel.query.mockResolvedValue([
      { content: 'earlier question', id: 'm-1', role: 'user' },
      { content: 'earlier answer', id: 'm-2', role: 'assistant' },
      {
        content: 'stopped before the CLI saw it',
        fileList: [{ name: 'spec.pdf', url: 'files/spec.pdf' }],
        id: 'm-3',
        role: 'user',
      },
    ]);

    const prepared = await prepareHeteroRun(deps, ctx, input, 'op-1', inSandbox);

    expect(mocks.getFullFileUrl).toHaveBeenCalledWith('files/spec.pdf');
    expect(prepared.conversationHistory).toEqual([
      { content: 'earlier question', role: 'user' },
      { content: 'earlier answer', role: 'assistant' },
      { content: 'stopped before the CLI saw it', role: 'user' },
    ]);
    expect(prepared.unansweredUserTurns).toBeUndefined();
    // A resumed run still gets its fallback context built from that history.
    expect(prepared.heteroParams.resumeFallbackSystemContext).toBeDefined();
  });

  it('hands images pasted into the prompt to the CLI after the attached ones', async () => {
    const { deps } = createDeps();
    const pasted = '![image.png](https://app.lobehub.com/f/file_pasted)\n\nCI 挂了';
    mocks.resolveInlineImages.mockResolvedValue([
      { id: 'file_pasted', url: 'https://bucket.example.com/pasted.png?sig=1' },
    ]);
    const attached = {
      ...input,
      runAttachments: {
        ...input.runAttachments,
        imageList: [
          { alt: 'a.png', id: 'file_attached', url: 'https://bucket.example.com/a.png?sig=2' },
        ],
      },
    };

    const prepared = await prepareHeteroRun(
      deps,
      { ...ctx, prompt: pasted },
      attached,
      'op-1',
      inSandbox,
    );

    expect(mocks.resolveInlineImages).toHaveBeenCalledWith(deps, pasted, ['file_attached']);
    expect(prepared.heteroParams.imageList).toEqual([
      { id: 'file_attached', url: 'https://bucket.example.com/a.png?sig=2' },
      { id: 'file_pasted', url: 'https://bucket.example.com/pasted.png?sig=1' },
    ]);
  });

  it('never resolves pasted images or the GitHub credential for a share visitor', async () => {
    // A share run skips the GitHub read, so the barrier would never open.
    const { credsGet, deps, messageModel, topicModel } = createDeps();
    messageModel.query.mockResolvedValue([]);
    topicModel.findById.mockResolvedValue({ metadata: {} });
    mocks.getResumeSessionId.mockResolvedValue(undefined);
    mocks.signHeteroOperationJWT.mockResolvedValue('jwt');

    const prepared = await prepareHeteroRun(
      deps,
      { ...ctx, shareGate: { shareId: 'share-1', visitorUserId: 'visitor-1' } },
      input,
      'op-1',
      inSandbox,
    );

    expect(mocks.resolveInlineImages).not.toHaveBeenCalled();
    expect(prepared.heteroParams.imageList).toBeUndefined();
    expect(deps.getMarketService).not.toHaveBeenCalled();
    expect(credsGet).not.toHaveBeenCalled();
    expect(mocks.signHeteroOperationJWT).toHaveBeenCalledWith(
      expect.objectContaining({
        capabilities: ['hetero:ingest', 'hetero:finish', 'hetero:intervention:read', 'work:write'],
      }),
    );
  });

  it('dispatches without pasted images when resolving them fails', async () => {
    const { deps, messageModel, topicModel } = createDeps();
    deps.getMarketService.mockRejectedValue(new Error('market down'));
    messageModel.query.mockResolvedValue([]);
    topicModel.findById.mockResolvedValue({ metadata: {} });
    mocks.getResumeSessionId.mockResolvedValue(undefined);
    mocks.signHeteroOperationJWT.mockResolvedValue('jwt');
    mocks.resolveInlineImages.mockRejectedValue(new Error('db down'));

    const prepared = await prepareHeteroRun(deps, ctx, input, 'op-1', inSandbox);

    expect(prepared.heteroParams.imageList).toBeUndefined();
    expect(prepared.heteroParams.jwt).toBe('jwt');
  });

  it("opens the CLI's turn with when the user sent it, ahead of the device it came from", async () => {
    const { deps, messageModel, topicModel } = createDeps();
    deps.getMarketService.mockRejectedValue(new Error('market down'));
    messageModel.query.mockResolvedValue([]);
    topicModel.findById.mockResolvedValue({ metadata: {} });
    mocks.getResumeSessionId.mockResolvedValue(undefined);
    mocks.signHeteroOperationJWT.mockResolvedValue('jwt');

    const prepared = await prepareHeteroRun(
      deps,
      {
        ...ctx,
        userMessageMetadata: {
          sentAt: { time: '2026-12-11T23:52:07+08:00', timezone: 'Asia/Shanghai' },
          sourceDevice: { id: 'dev-1' },
        },
      },
      input,
      'op-1',
      inSandbox,
    );

    const systemContext = prepared.heteroParams.systemContext as string;
    expect(systemContext).toContain(
      '<sent_at time="2026-12-11T23:52:07+08:00" weekday="Friday" timezone="Asia/Shanghai" />',
    );
    expect(systemContext.indexOf('<sent_at')).toBeLessThan(
      systemContext.indexOf('<sent_from_device'),
    );
  });

  describe('learned expertise', () => {
    const settleReads = () => {
      const { deps, messageModel, topicModel } = createDeps();
      deps.getMarketService.mockRejectedValue(new Error('no market'));
      messageModel.query.mockResolvedValue([]);
      topicModel.findById.mockResolvedValue({ metadata: {} });
      mocks.getResumeSessionId.mockResolvedValue(undefined);
      mocks.signHeteroOperationJWT.mockResolvedValue('jwt');
      return deps;
    };
    const expertise = '<expertise>\n<domain id="release-notes">P-01</domain>\n</expertise>';

    // The external agent never reaches `operationPrep`, which builds the
    // expertise snapshot for built-in agents: the self-evolved rules must
    // still open its turn, on the sandbox and the device path alike.
    it("opens the external agent's turn with its learned expertise, after the agent's own context", async () => {
      const deps = settleReads();
      mocks.buildHeteroExpertiseContext.mockResolvedValue(expertise);

      const prepared = await prepareHeteroRun(
        deps,
        {
          ...ctx,
          agentConfig: {
            agencyConfig: { heterogeneousProvider: { systemContext: 'Agent rules first.' } },
            id: 'agent-1',
          },
        },
        input,
        'op-1',
        inSandbox,
      );

      expect(mocks.buildHeteroExpertiseContext).toHaveBeenCalledWith(deps, {
        agentId: 'agent-1',
        shareGate: undefined,
        trigger: 'chat',
      });
      // The device dispatch builds its own context from this.
      expect(prepared.expertiseContext).toBe(expertise);
      const systemContext = prepared.heteroParams.systemContext as string;
      expect(systemContext).toContain(expertise);
      expect(systemContext.indexOf('Agent rules first.')).toBeLessThan(
        systemContext.indexOf('<expertise>'),
      );
    });

    it('reads the reviewed agent for an Agent Signal run', async () => {
      const deps = settleReads();

      await prepareHeteroRun(
        deps,
        { ...ctx, appContext: { agentSignal: { agentId: 'agent-reviewed' } } },
        input,
        'op-1',
        inSandbox,
      );

      expect(mocks.buildHeteroExpertiseContext).toHaveBeenCalledWith(
        deps,
        expect.objectContaining({ agentId: 'agent-reviewed' }),
      );
    });

    // A resumed CLI session kept the block its first turn received: another
    // copy every turn would stack up in the session and double the payload.
    it('leaves a resumed session to the copy it already has, and keeps it for the fresh fallback', async () => {
      const deps = settleReads();
      mocks.getResumeSessionId.mockResolvedValue('cc-sess');
      mocks.buildHeteroExpertiseContext.mockResolvedValue(expertise);

      const prepared = await prepareHeteroRun(deps, ctx, input, 'op-1', inSandbox);

      expect(prepared.heteroParams.systemContext ?? '').not.toContain('<expertise>');
      const fallback = prepared.heteroParams.resumeFallbackSystemContext as string;
      expect(fallback.split('<expertise>')).toHaveLength(2);
    });

    it('dispatches without the block when there is no expertise to inject', async () => {
      const deps = settleReads();

      const prepared = await prepareHeteroRun(deps, ctx, input, 'op-1', inSandbox);

      expect(prepared.heteroParams.systemContext ?? '').not.toContain('<expertise>');
    });
  });

  it.each([
    { env: undefined, entrypoint: 'lobehub' },
    { env: { CLAUDE_CODE_ENTRYPOINT: 'custom' }, entrypoint: 'lobehub' },
    { env: { CLAUDE_CODE_ENTRYPOINT: '' }, entrypoint: '' },
  ])('forwards the Claude Code launch source for config $env', async ({ env, entrypoint }) => {
    const { deps, messageModel, topicModel } = createDeps();
    deps.getMarketService.mockRejectedValue(new Error('no market'));
    messageModel.query.mockResolvedValue([]);
    topicModel.findById.mockResolvedValue({ metadata: {} });
    mocks.getResumeSessionId.mockResolvedValue(undefined);
    mocks.signHeteroOperationJWT.mockResolvedValue('jwt');

    const prepared = await prepareHeteroRun(
      deps,
      ctx,
      {
        ...input,
        heteroType: 'claude-code',
        heterogeneousProvider: { env, type: 'claude-code' },
      },
      'op-1',
      inSandbox,
    );

    expect(prepared.heteroParams.claudeCodeEntrypoint).toBe(entrypoint);
  });

  it('omits claudeCodeEntrypoint for non-claude-code runs', async () => {
    const { deps, messageModel, topicModel } = createDeps();
    deps.getMarketService.mockRejectedValue(new Error('no market'));
    messageModel.query.mockResolvedValue([]);
    topicModel.findById.mockResolvedValue({ metadata: {} });
    mocks.getResumeSessionId.mockResolvedValue(undefined);
    mocks.signHeteroOperationJWT.mockResolvedValue('jwt');

    const prepared = await prepareHeteroRun(
      deps,
      ctx,
      {
        ...input,
        heteroType: 'codex',
        heterogeneousProvider: { type: 'codex' },
      },
      'op-1',
      inSandbox,
    );

    expect(prepared.heteroParams.claudeCodeEntrypoint).toBeUndefined();
  });

  describe('goal page side chat', () => {
    const goalCtx = {
      ...ctx,
      appContext: { scope: 'main', viewedGoal: { goalId: 'goal-viewed' } },
    };

    const settleReads = () => {
      const { deps, messageModel, topicModel } = createDeps();
      deps.getMarketService.mockRejectedValue(new Error('no market'));
      messageModel.query.mockResolvedValue([]);
      topicModel.findById.mockResolvedValue({ metadata: {} });
      mocks.getResumeSessionId.mockResolvedValue(undefined);
      mocks.signHeteroOperationJWT.mockResolvedValue('jwt');
      mocks.getGoalGraph.mockResolvedValue({
        decisions: [],
        goal: {
          id: 'goal-viewed',
          requirement: 'Move the Channel code into Cloud',
          status: 'running',
          title: 'Migrate Channel to Cloud',
        },
        nodes: [{ kind: 'task', status: 'running', title: 'Move the server half' }],
      });
      return deps;
    };

    // The external agent never reaches `operationPrep`, which injects the
    // overview for built-in agents: "this goal" must still mean the open one.
    it('hands the viewed goal overview to the external agent', async () => {
      const deps = settleReads();

      const prepared = await prepareHeteroRun(deps, goalCtx, input, 'op-1', inSandbox);

      expect(mocks.getGoalGraph).toHaveBeenCalledWith('goal-viewed');
      expect(prepared.agentSystemContext).toContain('<goal_overview>');
      expect(prepared.agentSystemContext).toContain('Goal: Migrate Channel to Cloud [running]');
      expect(prepared.agentSystemContext).toContain('[running] Move the server half');
      expect(prepared.heteroParams.systemContext).toContain('Migrate Channel to Cloud');
    });

    it('never reads the owner goal graph for a share visitor', async () => {
      const deps = settleReads();

      const prepared = await prepareHeteroRun(
        deps,
        { ...goalCtx, shareGate: { shareId: 'share-1', visitorUserId: 'visitor-1' } },
        input,
        'op-1',
        inSandbox,
      );

      expect(mocks.getGoalGraph).not.toHaveBeenCalled();
      expect(prepared.agentSystemContext ?? '').not.toContain('<goal_overview>');
    });
  });
});
