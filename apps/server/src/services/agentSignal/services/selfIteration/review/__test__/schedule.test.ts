import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import type { AgentSignalSourceEventInput } from '@/server/services/agentSignal/emitter';

import type {
  ListNightlyReviewAgentTargetsInput,
  ListNightlyReviewEligibleUsersInput,
  NightlyReviewAgentTarget,
  NightlyReviewEligibleUser,
  NightlyReviewEnqueueOptions,
} from '../schedule';
import {
  buildNightlyReviewSourceId,
  createSelfReviewScheduleService,
  createServerNightlyReviewScheduleService,
  NIGHTLY_REVIEW_AGENT_STAGGER_SECONDS,
} from '../schedule';

const mocks = vi.hoisted(() => ({
  enqueueAgentSignalSourceEvent: vi.fn(),
  listActiveAgentTargets: vi.fn(),
  listEligibleUsers: vi.fn(),
  modelConstructor: vi.fn(),
}));

vi.mock('@/database/models/agentSignal/nightlyReview', () => ({
  AgentSignalNightlyReviewModel: mocks.modelConstructor.mockImplementation(function () {
    return {
      listActiveAgentTargets: mocks.listActiveAgentTargets,
      listEligibleUsers: mocks.listEligibleUsers,
    };
  }),
}));

vi.mock('@/server/services/agentSignal/emitter', () => ({
  enqueueAgentSignalSourceEvent: mocks.enqueueAgentSignalSourceEvent,
}));

const createDeps = () => ({
  enqueueSource: vi
    .fn<
      (
        input: AgentSignalSourceEventInput<'agent.nightly_review.requested'>,
        options: NightlyReviewEnqueueOptions,
      ) => Promise<unknown>
    >()
    .mockResolvedValue(undefined),
  listActiveAgentTargets: vi
    .fn<(input: ListNightlyReviewAgentTargetsInput) => Promise<NightlyReviewAgentTarget[]>>()
    .mockResolvedValue([{ agentId: 'agent-1' }]),
  listEligibleUsers: vi
    .fn<(input?: ListNightlyReviewEligibleUsersInput) => Promise<NightlyReviewEligibleUser[]>>()
    .mockResolvedValue([
      {
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        id: 'user-1',
        timezone: 'Asia/Shanghai',
      },
    ]),
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('nightlyReviewScheduleService', () => {
  describe('dispatchNightlyReviewForUser', () => {
    it('enqueues Shanghai user nightly review sources with previous full local day window', async () => {
      /**
       * @example
       * expect(summary).toEqual({ enqueued: 1, skipped: 0 });
       */
      const deps = createDeps();
      const service = createSelfReviewScheduleService(deps);

      const summary = await service.dispatchNightlyReviewForUser({
        requestedAt: new Date('2026-05-03T18:30:00.000Z'),
        user: {
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          id: 'user-1',
          timezone: 'Asia/Shanghai',
        },
      });

      expect(summary).toEqual({ enqueued: 1, skipped: 0 });
      expect(deps.listActiveAgentTargets).toHaveBeenCalledWith({
        limit: undefined,
        userId: 'user-1',
        windowEnd: new Date('2026-05-03T16:00:00.000Z'),
        windowStart: new Date('2026-05-02T16:00:00.000Z'),
      });
      expect(deps.enqueueSource).toHaveBeenCalledWith(
        {
          payload: {
            agentId: 'agent-1',
            localDate: '2026-05-03',
            requestedAt: '2026-05-03T18:30:00.000Z',
            reviewWindowEnd: '2026-05-03T16:00:00.000Z',
            reviewWindowStart: '2026-05-02T16:00:00.000Z',
            timezone: 'Asia/Shanghai',
            userId: 'user-1',
          },
          sourceId: 'nightly-review:user-1:agent-1:2026-05-03',
          sourceType: 'agent.nightly_review.requested',
          timestamp: new Date('2026-05-03T18:30:00.000Z').getTime(),
        },
        { delaySeconds: 0 },
      );
    });

    it('staggers the queued start of each agent review for the same user', async () => {
      /**
       * Every review run locks the same user's budget rows; enqueueing all of a user's agents
       * at once makes those runs queue on their own rows.
       *
       * @example
       * expect(delays).toEqual([0, 45, 90]);
       */
      const deps = createDeps();
      deps.listActiveAgentTargets.mockResolvedValue([
        { agentId: 'agent-1' },
        { agentId: 'agent-2' },
        { agentId: 'agent-3' },
      ]);
      const service = createSelfReviewScheduleService(deps);

      const summary = await service.dispatchNightlyReviewForUser({
        requestedAt: new Date('2026-05-03T18:30:00.000Z'),
        user: {
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          id: 'user-1',
          timezone: 'Asia/Shanghai',
        },
      });

      expect(summary).toEqual({ enqueued: 3, skipped: 0 });
      expect(NIGHTLY_REVIEW_AGENT_STAGGER_SECONDS).toBeGreaterThanOrEqual(30);
      expect(
        deps.enqueueSource.mock.calls.map(([input, options]) => [
          input.payload.agentId,
          options.delaySeconds,
        ]),
      ).toEqual([
        ['agent-1', 0],
        ['agent-2', NIGHTLY_REVIEW_AGENT_STAGGER_SECONDS],
        ['agent-3', 2 * NIGHTLY_REVIEW_AGENT_STAGGER_SECONDS],
      ]);
    });

    it('skips users outside the local night window without enqueueing', async () => {
      /**
       * @example
       * expect(summary.skipped).toBe(1);
       */
      const deps = createDeps();
      const service = createSelfReviewScheduleService(deps);

      const summary = await service.dispatchNightlyReviewForUser({
        requestedAt: new Date('2026-05-03T20:30:00.000Z'),
        user: {
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          id: 'user-1',
          timezone: 'Asia/Shanghai',
        },
      });

      expect(summary).toEqual({ enqueued: 0, skipped: 1 });
      expect(deps.listActiveAgentTargets).not.toHaveBeenCalled();
      expect(deps.enqueueSource).not.toHaveBeenCalled();
    });

    it('falls back to UTC for invalid timezone values without throwing', async () => {
      /**
       * @example
       * expect(source.payload.timezone).toBe('UTC');
       */
      const deps = createDeps();
      const service = createSelfReviewScheduleService(deps);

      await expect(
        service.dispatchNightlyReviewForUser({
          requestedAt: new Date('2026-05-04T02:30:00.000Z'),
          user: {
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            id: 'user-1',
            timezone: 'Invalid/Zone',
          },
        }),
      ).resolves.toEqual({ enqueued: 1, skipped: 0 });
      expect(deps.enqueueSource).toHaveBeenCalledWith(
        expect.objectContaining<
          Partial<AgentSignalSourceEventInput<'agent.nightly_review.requested'>>
        >({
          payload: expect.objectContaining({
            localDate: '2026-05-03',
            reviewWindowEnd: '2026-05-04T00:00:00.000Z',
            reviewWindowStart: '2026-05-03T00:00:00.000Z',
            timezone: 'UTC',
          }),
          sourceId: 'nightly-review:user-1:agent-1:2026-05-03',
        }),
        { delaySeconds: 0 },
      );
    });
  });

  describe('listEligibleUsersPage', () => {
    it('returns one page and a stable cursor without scanning the next page inline', async () => {
      /**
       * ROOT CAUSE:
       *
       * The old service treated `limit` as a page size inside `while (true)`, retaining one cron
       * request while it traversed the complete user table and enqueued every target.
       *
       * Before: one call consumed page 1, page 2, and the terminal empty page.
       * After: one call consumes page 1 only; a durable workflow owns the returned cursor.
       *
       * @example
       * expect(deps.listEligibleUsers).toHaveBeenCalledOnce();
       */
      const deps = createDeps();
      deps.listEligibleUsers.mockResolvedValue([
        {
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          id: 'user-1',
          timezone: 'Asia/Shanghai',
        },
        {
          createdAt: new Date('2026-02-01T00:00:00.000Z'),
          id: 'user-2',
          timezone: 'Asia/Shanghai',
        },
      ]);
      const service = createSelfReviewScheduleService(deps);

      const page = await service.listEligibleUsersPage({ limit: 2 });

      expect(page).toEqual({
        nextCursor: {
          createdAt: new Date('2026-02-01T00:00:00.000Z'),
          id: 'user-2',
        },
        users: expect.arrayContaining([
          expect.objectContaining({ id: 'user-1' }),
          expect.objectContaining({ id: 'user-2' }),
        ]),
      });
      expect(deps.listEligibleUsers).toHaveBeenCalledOnce();
      expect(deps.listEligibleUsers).toHaveBeenCalledWith({ limit: 2 });
      expect(deps.listActiveAgentTargets).not.toHaveBeenCalled();
      expect(deps.enqueueSource).not.toHaveBeenCalled();
    });

    /**
     * ROOT CAUSE:
     *
     * The candidate scan had no predicate, so every cron fire walked all 321k users to reach
     * the handful actually inside their 02:00-04:00 window — ~18h of flow-controlled work per
     * hourly fire, which drifted every user's review later each day. The local window itself
     * stays here rather than in SQL; only the activity floor is pushed down.
     *
     * @example
     * expect(deps.listEligibleUsers).toHaveBeenCalledWith(
     *   expect.objectContaining({ activeSince: new Date('2026-05-02T12:05:00.000Z') }),
     * );
     */
    it('narrows the candidate scan to recently active users', async () => {
      const deps = createDeps();
      deps.listEligibleUsers.mockResolvedValue([]);
      const service = createSelfReviewScheduleService(deps);
      const requestedAt = new Date('2026-05-03T18:05:00.000Z');

      await service.listEligibleUsersPage({ limit: 50, requestedAt });

      expect(deps.listEligibleUsers).toHaveBeenCalledWith({
        activeSince: new Date('2026-05-02T12:05:00.000Z'),
        limit: 50,
        // The SQL prefilter is the 02:00-04:00 window widened by one hour on each side.
        localHourWindow: { at: requestedAt, endHourExclusive: 5, startHour: 1 },
        requestedAt,
      });
    });

    it('filters the bot-retro job to its own 04:00-06:00 local window', async () => {
      const deps = createDeps();
      const createdAt = new Date('2026-01-01T00:00:00.000Z');
      // At 2026-05-03T20:30Z: Shanghai is 04:30 (in), Tokyo is 05:30 (in), Bangkok is 03:30 (out).
      deps.listEligibleUsers.mockResolvedValue([
        { createdAt, id: 'shanghai', timezone: 'Asia/Shanghai' },
        { createdAt, id: 'tokyo', timezone: 'Asia/Tokyo' },
        { createdAt, id: 'bangkok', timezone: 'Asia/Bangkok' },
      ]);
      const service = createSelfReviewScheduleService(deps);
      const requestedAt = new Date('2026-05-03T20:30:00.000Z');

      const page = await service.listEligibleUsersPage({
        job: 'bot-retro',
        limit: 50,
        requestedAt,
      });

      expect(deps.listEligibleUsers).toHaveBeenCalledWith({
        activeSince: new Date('2026-05-02T14:30:00.000Z'),
        limit: 50,
        localHourWindow: { at: requestedAt, endHourExclusive: 7, startHour: 3 },
        requestedAt,
      });
      expect(page.users.map((user) => user.id)).toEqual(['shanghai', 'tokyo']);
    });

    /**
     * ROOT CAUSE:
     *
     * Pagination fanned every recently active user out to its own QStash execute workflow, and
     * ~22 of 24 of those runs exited after discovering the user was outside the local 02:00-04:00
     * window. The exact window now runs in the paginate step (and the Labs → Self-evolving switch
     * in the SQL scan), so ineligible users never cost a message or a workflow run.
     *
     * At 2026-05-03T18:30Z: Shanghai is 02:30 (in), Tokyo is 03:30 (in), Bangkok is 01:30 (passes
     * the widened SQL prefilter, out of the exact window), New York is 14:30 (out).
     */
    it('drops users outside the exact night window', async () => {
      const deps = createDeps();
      const createdAt = new Date('2026-01-01T00:00:00.000Z');
      deps.listEligibleUsers.mockResolvedValue([
        { createdAt, id: 'shanghai', timezone: 'Asia/Shanghai' },
        { createdAt, id: 'tokyo', timezone: 'Asia/Tokyo' },
        { createdAt, id: 'bangkok', timezone: 'Asia/Bangkok' },
        { createdAt, id: 'new-york', timezone: 'America/New_York' },
      ]);
      const service = createSelfReviewScheduleService(deps);

      const page = await service.listEligibleUsersPage({
        limit: 50,
        requestedAt: new Date('2026-05-03T18:30:00.000Z'),
      });

      expect(page.users.map((user) => user.id)).toEqual(['shanghai', 'tokyo']);
      expect(page.nextCursor).toBeUndefined();
    });

    /**
     * Filtering must never truncate the traversal: the cursor follows the scanned rows, so a full
     * page whose users were all filtered out still continues to the next page.
     *
     * @example
     * expect(page).toEqual({ nextCursor: { createdAt, id: 'user-2' }, users: [] });
     */
    it('keeps the next cursor when every scanned user is filtered out', async () => {
      const deps = createDeps();
      const createdAt = new Date('2026-01-01T00:00:00.000Z');
      deps.listEligibleUsers.mockResolvedValue([
        { createdAt, id: 'user-1', timezone: 'America/New_York' },
        { createdAt, id: 'user-2', timezone: 'Europe/London' },
      ]);
      const service = createSelfReviewScheduleService(deps);

      const page = await service.listEligibleUsersPage({
        limit: 2,
        requestedAt: new Date('2026-05-03T18:30:00.000Z'),
      });

      expect(page).toEqual({ nextCursor: { createdAt, id: 'user-2' }, users: [] });
    });

    /**
     * @example
     * expect(deps.listEligibleUsers).toHaveBeenCalledWith({ limit: 50 });
     */
    it('leaves the scan unnarrowed when no schedule instant is supplied', async () => {
      const deps = createDeps();
      deps.listEligibleUsers.mockResolvedValue([]);
      const service = createSelfReviewScheduleService(deps);

      await service.listEligibleUsersPage({ limit: 50 });

      expect(deps.listEligibleUsers).toHaveBeenCalledWith({ limit: 50 });
    });
  });

  describe('buildNightlyReviewSourceId', () => {
    it('produces a stable nightly review source id', () => {
      /**
       * @example
       * expect(sourceId).toBe('nightly-review:user-1:agent-1:2026-05-04');
       */
      expect(
        buildNightlyReviewSourceId({
          agentId: 'agent-1',
          localDate: '2026-05-04',
          userId: 'user-1',
        }),
      ).toBe('nightly-review:user-1:agent-1:2026-05-04');
    });
  });

  describe('createServerNightlyReviewScheduleService', () => {
    it('calls the model methods and enqueues source payloads through the server adapter', async () => {
      /**
       * @example
       * expect(summary.enqueued).toBe(1);
       */
      mocks.listEligibleUsers.mockResolvedValue([
        {
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          id: 'user-1',
          timezone: 'Asia/Shanghai',
        },
      ]);
      mocks.listActiveAgentTargets.mockResolvedValue([{ agentId: 'agent-1' }]);
      mocks.enqueueAgentSignalSourceEvent.mockResolvedValue({
        accepted: true,
        scopeKey: 'user-1:agent-1',
        workflowRunId: 'workflow-1',
      });
      const db = {} as unknown as LobeChatDatabase;
      const service = createServerNightlyReviewScheduleService(db);

      const page = await service.listEligibleUsersPage({
        cursor: { createdAt: new Date('2026-01-01T00:00:00.000Z'), id: 'cursor-user' },
        limit: 10,
        whitelist: ['user-1'],
      });
      const summary = await service.dispatchNightlyReviewForUser({
        requestedAt: new Date('2026-05-03T18:30:00.000Z'),
        targetLimit: 3,
        user: page.users[0]!,
      });

      expect(summary).toEqual({ enqueued: 1, skipped: 0 });
      expect(page.nextCursor).toBeUndefined();
      expect(mocks.modelConstructor).toHaveBeenCalledWith(db);
      expect(mocks.listEligibleUsers).toHaveBeenCalledWith({
        cursor: { createdAt: new Date('2026-01-01T00:00:00.000Z'), id: 'cursor-user' },
        limit: 10,
        whitelist: ['user-1'],
      });
      expect(mocks.listActiveAgentTargets).toHaveBeenCalledWith('user-1', {
        limit: 3,
        windowEnd: new Date('2026-05-03T16:00:00.000Z'),
        windowStart: new Date('2026-05-02T16:00:00.000Z'),
      });
      expect(mocks.enqueueAgentSignalSourceEvent).toHaveBeenCalledWith(
        {
          payload: {
            agentId: 'agent-1',
            localDate: '2026-05-03',
            requestedAt: '2026-05-03T18:30:00.000Z',
            reviewWindowEnd: '2026-05-03T16:00:00.000Z',
            reviewWindowStart: '2026-05-02T16:00:00.000Z',
            timezone: 'Asia/Shanghai',
            userId: 'user-1',
          },
          sourceId: 'nightly-review:user-1:agent-1:2026-05-03',
          sourceType: 'agent.nightly_review.requested',
          timestamp: new Date('2026-05-03T18:30:00.000Z').getTime(),
        },
        {
          agentId: 'agent-1',
          userId: 'user-1',
        },
        { delaySeconds: 0 },
      );
    });
  });
});
