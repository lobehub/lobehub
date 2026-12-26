import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createStepRunner } from '@/server/workflows/testing/stepContext';

const mocks = vi.hoisted(() => ({
  buildUserPersonaJobInput: vi.fn(),
  checkGuard: vi.fn(),
  composeWriting: vi.fn(),
  ensureWorkflowStarted: vi.fn(),
  evaluateAutoPersonaEligibility: vi.fn(),
  getServerDB: vi.fn(),
  isHourlyMemoryExtractionCancellationRequested: vi.fn(),
}));

vi.mock('@/database/server', () => ({
  getServerDB: mocks.getServerDB,
}));

vi.mock('@/server/services/memory/userMemory/persona/service', () => ({
  buildUserPersonaJobInput: mocks.buildUserPersonaJobInput,
  evaluateAutoPersonaEligibility: mocks.evaluateAutoPersonaEligibility,
  UserPersonaService: vi.fn(function () {
    return { composeWriting: mocks.composeWriting };
  }),
}));

vi.mock('../runGuard', () => ({
  checkGuard: mocks.checkGuard,
  ensureWorkflowStarted: mocks.ensureWorkflowStarted,
}));

vi.mock('../utils', () => ({
  isHourlyMemoryExtractionCancelled: mocks.isHourlyMemoryExtractionCancellationRequested,
}));

const { personaUpdateHandler } = await import('../personaUpdate');

describe('personaUpdateHandler run guard', () => {
  beforeEach(() => {
    mocks.checkGuard.mockReset();
    mocks.composeWriting.mockReset();
    mocks.ensureWorkflowStarted.mockReset();
    mocks.getServerDB.mockReset();
    mocks.isHourlyMemoryExtractionCancellationRequested.mockReset();
    mocks.ensureWorkflowStarted.mockResolvedValue({ started: true });
    mocks.getServerDB.mockResolvedValue({});
    mocks.isHourlyMemoryExtractionCancellationRequested.mockResolvedValue(false);
  });

  it('starts the workflow before checking the run guard or parsing payload', async () => {
    /**
     * @example
     * await expect(personaUpdateHandler(context)).resolves.toMatchObject({ skipped: true });
     */
    mocks.checkGuard.mockResolvedValue({
      block: {
        matchedKey: 'workflow:run-guard:global',
        reason: 'maintenance',
        scope: 'global',
      },
      response: {
        message: 'Memory workflow disabled by run guard (maintenance); skipping.',
        processedUsers: 0,
        skipped: true,
      },
      result: false,
    });

    const context = {
      requestPayload: { userIds: ['user-1'] },
      run: createStepRunner(),
      workflowRunId: 'wfr_persona',
    };

    await expect(personaUpdateHandler(context as never)).resolves.toEqual({
      message: 'Memory workflow disabled by run guard (maintenance); skipping.',
      processedUsers: 0,
      skipped: true,
    });

    expect(context.run).not.toHaveBeenCalled();
    expect(mocks.ensureWorkflowStarted).toHaveBeenCalledWith(
      context,
      'api/workflows/memory-user-memory/pipelines/persona/update-writing',
    );
    expect(mocks.checkGuard).toHaveBeenCalledWith(
      context,
      'api/workflows/memory-user-memory/pipelines/persona/update-writing',
      { response: { processedUsers: 0 } },
    );
  });

  it('skips persona writing when the hourly task is cancelled', async () => {
    /**
     * @example
     * await expect(personaUpdateHandler(context)).resolves.toMatchObject({ processedUsers: 0 });
     */
    mocks.checkGuard.mockResolvedValue({ result: true });
    mocks.isHourlyMemoryExtractionCancellationRequested.mockResolvedValue(true);

    const context = {
      requestPayload: {
        hourlyTaskId: '00000000-0000-4000-8000-000000000001',
        userIds: ['user-1'],
      },
      run: createStepRunner(),
      workflowRunId: 'wfr_persona',
    };

    await expect(personaUpdateHandler(context as never)).resolves.toEqual({
      message: 'User persona processed via workflow.',
      processedUsers: 0,
    });

    expect(mocks.isHourlyMemoryExtractionCancellationRequested).toHaveBeenCalledWith(
      '00000000-0000-4000-8000-000000000001',
    );
    expect(mocks.buildUserPersonaJobInput).not.toHaveBeenCalled();
    expect(mocks.composeWriting).not.toHaveBeenCalled();
  });
});

describe('personaUpdateHandler persona writer failures', () => {
  const planRefusal = {
    _responseBody: { plan: 'free', tier: 'pro' },
    error: {
      message: 'Model "gpt-6.3-astra" is available on paid plans only (model tier: pro).',
    },
    errorType: 403,
    message: 'Model "gpt-6.3-astra" is available on paid plans only (model tier: pro).',
    provider: 'lobehub',
  };

  const stepResultOf = (context: ReturnType<typeof makeContext>, stepName: string) => {
    const index = context.run.mock.calls.findIndex(([name]) => name === stepName);
    return context.run.mock.results[index]?.value;
  };

  const makeContext = (userIds: string[], extra?: { automatic?: boolean; force?: boolean }) => ({
    requestPayload: { ...extra, userIds },
    run: createStepRunner(),
    workflowRunId: 'wfr_persona',
  });

  beforeEach(() => {
    mocks.buildUserPersonaJobInput.mockReset();
    mocks.checkGuard.mockReset();
    mocks.composeWriting.mockReset();
    mocks.ensureWorkflowStarted.mockReset();
    mocks.evaluateAutoPersonaEligibility.mockReset();
    mocks.getServerDB.mockReset();
    mocks.isHourlyMemoryExtractionCancellationRequested.mockReset();
    mocks.buildUserPersonaJobInput.mockResolvedValue({ memoryIds: [] });
    mocks.checkGuard.mockResolvedValue({ result: true });
    mocks.ensureWorkflowStarted.mockResolvedValue({ started: true });
    mocks.evaluateAutoPersonaEligibility.mockResolvedValue({
      eligible: true,
      mode: 'weekly_refresh',
      preserveUserEdits: false,
    });
    mocks.getServerDB.mockResolvedValue({});
    mocks.isHourlyMemoryExtractionCancellationRequested.mockResolvedValue(false);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('writes the persona of every user on the normal path', async () => {
    mocks.composeWriting.mockImplementation(async ({ userId }: { userId: string }) => ({
      diff: { id: `diff-${userId}` },
      document: { id: `doc-${userId}`, version: 2 },
    }));
    const context = makeContext(['user-1', 'user-2']);

    await expect(personaUpdateHandler(context as never)).resolves.toEqual({
      message: 'User persona processed via workflow.',
      processedUsers: 2,
    });
    await expect(
      stepResultOf(context, 'memory:pipelines:persona:update-writing:users:user-2'),
    ).resolves.toEqual({
      diffId: 'diff-user-2',
      documentId: 'doc-user-2',
      userId: 'user-2',
      version: 2,
    });
  });

  it('skips a user whose plan cannot use the persona writer model instead of failing the step', async () => {
    mocks.composeWriting.mockImplementation(async ({ userId }: { userId: string }) => {
      if (userId === 'free-user') throw planRefusal;
      return { document: { id: `doc-${userId}`, version: 1 } };
    });
    const context = makeContext(['free-user', 'paid-user']);

    // Resolves (HTTP 200) rather than throwing (HTTP 500 → QStash retry).
    await expect(personaUpdateHandler(context as never)).resolves.toEqual({
      message: 'User persona processed via workflow.',
      processedUsers: 1,
      skippedUsers: 1,
    });
    // The refused step completes with a skip result, so Upstash records it and never retries it.
    await expect(
      stepResultOf(context, 'memory:pipelines:persona:update-writing:users:free-user'),
    ).resolves.toEqual({
      reason: 'lobehub: Model "gpt-6.3-astra" is available on paid plans only (model tier: pro).',
      skipped: true,
      userId: 'free-user',
    });
    expect(mocks.composeWriting).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['FreePlanLimit'],
    ['InsufficientBudgetForModel'],
    ['LobeHubModelDeprecated'],
    ['SubscriptionPlanLimit'],
  ])('also skips on the %s refusal', async (errorType) => {
    mocks.composeWriting.mockRejectedValue({ errorType, provider: 'lobehub' });

    await expect(personaUpdateHandler(makeContext(['user-1']) as never)).resolves.toEqual({
      message: 'User persona processed via workflow.',
      processedUsers: 0,
      skippedUsers: 1,
    });
  });

  it.each([
    ['a usage-security block', { _responseBody: { reason: 'risk' }, errorType: 403 }],
    [
      'the subscription-only gate',
      { errorType: 403, message: 'Model "x" needs a Plus, Pro or Max subscription.' },
    ],
  ])('also skips on an explained 403: %s', async (_label, error) => {
    mocks.composeWriting.mockRejectedValue({ provider: 'lobehub', ...error });

    await expect(personaUpdateHandler(makeContext(['user-1']) as never)).resolves.toMatchObject({
      processedUsers: 0,
      skippedUsers: 1,
    });
  });

  it.each([
    ['a bare 403 without the gate explanation', { errorType: 403, provider: 'lobehub' }],
    ['an upstream 5xx', { errorType: 'ProviderBizError', provider: 'lobehub', status: 502 }],
    ['a timeout', new Error('The operation was aborted due to timeout')],
  ])('keeps %s retryable by failing the step', async (_label, error) => {
    mocks.composeWriting.mockRejectedValue(error);

    await expect(personaUpdateHandler(makeContext(['user-1']) as never)).rejects.toBe(error);
  });

  it('skips ineligible users and passes automatic + preserveUserEdits for eligible users on automatic runs', async () => {
    mocks.evaluateAutoPersonaEligibility
      .mockResolvedValueOnce({ eligible: false, reason: 'recently_updated' })
      .mockResolvedValueOnce({
        eligible: true,
        mode: 'weekly_refresh',
        preserveUserEdits: true,
      });
    mocks.composeWriting.mockResolvedValue({
      backingDocumentId: 'doc_bg_2',
      document: { id: 'persona_2', version: 3 },
      historyId: 'hist_2',
    });

    const context = makeContext(['user-recent', 'user-due'], { automatic: true, force: false });

    await expect(personaUpdateHandler(context as never)).resolves.toEqual({
      message: 'User persona processed via workflow.',
      processedUsers: 1,
      skippedUsers: 1,
    });
    expect(mocks.buildUserPersonaJobInput).toHaveBeenCalledTimes(1);
    expect(mocks.buildUserPersonaJobInput).toHaveBeenCalledWith(expect.anything(), 'user-due', {
      preserveUserEdits: true,
    });
    expect(mocks.composeWriting).toHaveBeenCalledWith(
      expect.objectContaining({
        automatic: true,
        operationId: 'wfr_persona',
        userId: 'user-due',
      }),
    );
  });
});
