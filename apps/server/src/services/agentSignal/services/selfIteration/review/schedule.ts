import { AGENT_SIGNAL_SOURCE_TYPES } from '@lobechat/agent-signal/source';
import { SpanStatusCode } from '@lobechat/observability-otel/api';
import { tracer } from '@lobechat/observability-otel/modules/agent-signal';
import dayjs from 'dayjs';
import timezonePlugin from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';

import { AgentSignalNightlyReviewModel } from '@/database/models/agentSignal/nightlyReview';
import type { LobeChatDatabase } from '@/database/type';
import type { AgentSignalSourceEventInput } from '@/server/services/agentSignal/emitter';
import { enqueueAgentSignalSourceEvent } from '@/server/services/agentSignal/emitter';

import { buildNightlyReviewSourceId } from '../types';

dayjs.extend(utc);
dayjs.extend(timezonePlugin);

const FALLBACK_TIMEZONE = 'UTC';

/**
 * Nightly jobs that share the scheduler: the Agent Signal self-review, and the retro a bot agent
 * writes about its day on chat platforms. Each reviews the previous local day.
 */
export type NightlyJob = 'bot-retro' | 'self-review';

/** Local hours (start inclusive, end exclusive) in which each nightly job runs. */
export const NIGHT_WINDOW_HOURS: Record<NightlyJob, { endExclusive: number; start: number }> = {
  'bot-retro': { endExclusive: 6, start: 4 },
  'self-review': { endExclusive: 4, start: 2 },
};

/**
 * How far back the candidate scan looks for user activity.
 *
 * A user is dispatched only if their local previous day had activity, and that day can start
 * at most `endExclusive + 24` hours before the cron instant. Taking the latest window keeps the
 * floor a strict superset of every per-user window of every job regardless of timezone.
 */
const ACTIVITY_LOOKBACK_HOURS =
  Math.max(...Object.values(NIGHT_WINDOW_HOURS).map((window) => window.endExclusive)) + 24;

const HOUR_IN_MS = 60 * 60 * 1000;

/**
 * Seconds between the queued starts of one user's nightly reviews.
 *
 * Every review run reserves and settles against the same user's budget rows, which are locked
 * with `SELECT ... FOR UPDATE`. Enqueueing all of a user's agents at once makes those runs queue
 * on their own rows (and spikes CPU across the fleet at the top of the window). The n-th agent of
 * a user is therefore delayed by `n * NIGHTLY_REVIEW_AGENT_STAGGER_SECONDS`; with the default
 * target limit of 20 the last one starts about 15 minutes later, well inside the review day.
 *
 * Staggering is applied on enqueue rather than through a per-user flow-control key: the Agent
 * Signal workflow only dispatches an async `execAgent` run and returns, so limiting its
 * parallelism would not bound the concurrent review runs that actually take the lock, and the
 * scope key (agent + user) still has to own the serialization of other Agent Signal events.
 */
export const NIGHTLY_REVIEW_AGENT_STAGGER_SECONDS = 45;

/**
 * Hours added on each side of the night window for the SQL local-hour prefilter.
 *
 * PostgreSQL resolves timezones with its own tzdata build, which can lag `Intl` by an offset
 * change. Widening the SQL window keeps it a strict superset of the exact `Intl` window that
 * {@link getLocalNightWindow} re-applies, so a tzdata disagreement can cost a skipped row in this
 * page but never a missed review.
 */
const SQL_PREFILTER_SLACK_HOURS = 1;

/** Active agent target returned by the nightly review scheduler data boundary. */
export interface NightlyReviewAgentTarget {
  /** Agent id that should receive one nightly review source event. */
  agentId: string;
}

/** User candidate returned by the nightly review scheduler data boundary. */
export interface NightlyReviewEligibleUser {
  /** User creation time used by stable scheduler pagination. */
  createdAt: Date;
  /** Stable user id. */
  id: string;
  /** IANA timezone for local night-window evaluation. */
  timezone?: string | null;
}

/** Cursor for stable nightly review user pagination. */
export interface NightlyReviewScheduleCursor {
  /** User creation time used as the primary cursor key. */
  createdAt: Date;
  /** User id used as the tie-break cursor key. */
  id: string;
}

/** Options for listing users during one nightly review dispatch pass. */
export interface ListNightlyReviewEligibleUsersInput {
  /** Activity floor below which a user cannot have anything to review. */
  activeSince?: Date;
  /** Cursor returned by the previous scheduler page. */
  cursor?: NightlyReviewScheduleCursor;
  /** Maximum eligible users to return. */
  limit?: number;
  /**
   * Coarse local-hour prefilter pushed into the user scan.
   *
   * Always a superset of the exact night window; the service re-checks the exact window after.
   */
  localHourWindow?: {
    /** UTC instant whose local hour is evaluated. */
    at: Date;
    /** Exclusive local hour upper bound. */
    endHourExclusive: number;
    /** Inclusive local hour lower bound. */
    startHour: number;
  };
  /** Optional allowlist for targeted backfills or tests. */
  whitelist?: string[];
}

/** Options for listing one user's active review targets in a UTC window. */
export interface ListNightlyReviewAgentTargetsInput {
  /** Maximum active agents to return. */
  limit?: number;
  /** User id whose active agents should be listed. */
  userId: string;
  /** Review window end in UTC. */
  windowEnd: Date;
  /** Review window start in UTC. */
  windowStart: Date;
}

/** Delivery options for one enqueued nightly review source. */
export interface NightlyReviewEnqueueOptions {
  /** Seconds the queue should hold the event before delivering it. */
  delaySeconds: number;
}

/** Queue and read adapters used by the pure nightly review scheduler service. */
export interface NightlyReviewScheduleAdapters {
  /**
   * Enqueues one AgentSignal source event for later handler execution.
   *
   * @default Server adapter uses {@link enqueueAgentSignalSourceEvent}
   */
  enqueueSource: (
    input: AgentSignalSourceEventInput<'agent.nightly_review.requested'>,
    options: NightlyReviewEnqueueOptions,
  ) => Promise<unknown>;
  /** Lists active self-iteration agent targets for one user and review window. */
  listActiveAgentTargets: (
    input: ListNightlyReviewAgentTargetsInput,
  ) => Promise<NightlyReviewAgentTarget[]>;
  /** Lists user candidates eligible for nightly review scheduling. */
  listEligibleUsers: (
    input?: ListNightlyReviewEligibleUsersInput,
  ) => Promise<NightlyReviewEligibleUser[]>;
}

/** Options for listing exactly one page of nightly review user candidates. */
export interface ListNightlyReviewEligibleUsersPageOptions extends ListNightlyReviewEligibleUsersInput {
  /**
   * Job whose local night window the page is filtered to.
   *
   * @default 'self-review'
   */
  job?: NightlyJob;
  /** Maximum eligible users returned by this page. */
  limit: number;
  /** UTC instant shared by the whole pagination tree, used to narrow the candidate scan. */
  requestedAt?: Date;
}

/** One cursor-paginated page of nightly review user candidates. */
export interface NightlyReviewEligibleUsersPage {
  /** Cursor to pass to the next pagination workflow, when another page may exist. */
  nextCursor?: NightlyReviewScheduleCursor;
  /** Users in this bounded page. */
  users: NightlyReviewEligibleUser[];
}

/** Options for dispatching nightly review sources for exactly one user. */
export interface DispatchNightlyReviewForUserOptions {
  /** UTC instant shared by every user execution started from the same schedule run. */
  requestedAt: Date;
  /** Maximum active agents to enqueue for this user. */
  targetLimit?: number;
  /** One user candidate owned by this execution. */
  user: NightlyReviewEligibleUser;
}

/** Summary returned by one nightly review dispatch pass. */
export interface NightlyReviewScheduleSummary {
  /** Number of source events successfully requested for enqueue. */
  enqueued: number;
  /** Number of eligible users skipped because their local time is outside the night window. */
  skipped: number;
}

/** Nightly review scheduler service API. */
export interface NightlyReviewScheduleService {
  /**
   * Dispatches nightly review request sources for exactly one user.
   *
   * Use when:
   * - The execution workflow owns one user from a paginated scheduler page
   * - Review execution should remain bounded by the per-user target limit
   *
   * Expects:
   * - `requestedAt` is shared by every user execution from the same schedule run
   * - The user came from {@link listEligibleUsersPage}
   *
   * Returns:
   * - A summary with enqueue and skip counts for this user
   */
  dispatchNightlyReviewForUser: (
    options: DispatchNightlyReviewForUserOptions,
  ) => Promise<NightlyReviewScheduleSummary>;

  /**
   * Lists exactly one stable cursor page of users.
   *
   * Use when:
   * - The pagination workflow needs one bounded page before fan-out
   * - A next workflow invocation will continue from the returned cursor
   *
   * Expects:
   * - `limit` is a positive, externally bounded page size
   * - The adapter sorts users by `createdAt, id`
   * - `requestedAt` narrows the scan to users with recent activity whose local clock is inside
   *   the night window; {@link dispatchNightlyReviewForUser} re-checks the window as a second gate
   *
   * Returns:
   * - Only users inside their night window (the adapter already dropped users whose Labs →
   *   Self-evolving switch is off), and a next cursor whenever the scanned page was full (even if
   *   every scanned user was filtered out)
   */
  listEligibleUsersPage: (
    options: ListNightlyReviewEligibleUsersPageOptions,
  ) => Promise<NightlyReviewEligibleUsersPage>;
}

/** One user's review day and whether their local clock is inside a job's night window. */
export interface LocalNightWindow {
  localDate: string;
  reviewWindowEnd: Date;
  reviewWindowStart: Date;
  timezone: string;
  withinWindow: boolean;
}

export { buildNightlyReviewSourceId } from '../types';

const resolveTimezone = (timezone: string | null | undefined): string => {
  if (!timezone) return FALLBACK_TIMEZONE;

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
    return timezone;
  } catch {
    return FALLBACK_TIMEZONE;
  }
};

/**
 * Resolves the previous local day under review and whether `now` falls in the job's night window.
 *
 * Invalid or missing timezones fall back to UTC.
 */
export const getLocalNightWindow = (
  now: Date,
  timezone: string | null | undefined,
  job: NightlyJob = 'self-review',
): LocalNightWindow => {
  const hours = NIGHT_WINDOW_HOURS[job];
  const resolvedTimezone = resolveTimezone(timezone);
  const localNow = dayjs(now).tz(resolvedTimezone);
  const reviewDate = localNow.subtract(1, 'day').format('YYYY-MM-DD');
  const localDayStart = dayjs.tz(localNow.format('YYYY-MM-DD'), resolvedTimezone).startOf('day');
  const localHour = localNow.hour();

  return {
    localDate: reviewDate,
    reviewWindowEnd: localDayStart.toDate(),
    reviewWindowStart: localDayStart.subtract(1, 'day').toDate(),
    timezone: resolvedTimezone,
    withinWindow: localHour >= hours.start && localHour < hours.endExclusive,
  };
};

/**
 * Creates a pure nightly review scheduler service from queue and read adapters.
 *
 * Use when:
 * - Tests need deterministic time and mocked storage/queue adapters
 * - Server code needs a cron-safe service that emits only AgentSignal sources
 *
 * Expects:
 * - `listEligibleUsers` reads timezone fresh for each dispatch pass
 * - Invalid timezone values can be safely normalized to UTC
 *
 * Returns:
 * - A scheduler service with bounded page-listing and single-user dispatch methods
 */
export const createSelfReviewScheduleService = (
  adapters: NightlyReviewScheduleAdapters,
): NightlyReviewScheduleService => {
  return {
    dispatchNightlyReviewForUser: async (options) => {
      return tracer.startActiveSpan(
        'agent_signal.nightly_review.schedule.execute_user',
        {
          attributes: {
            'agent.signal.nightly.target_limit': options.targetLimit ?? 0,
            'agent.signal.nightly.user_id': options.user.id,
          },
        },
        async (span) => {
          try {
            const now = options.requestedAt;
            let enqueued = 0;
            let skipped = 0;
            let targetCount = 0;

            const localWindow = getLocalNightWindow(now, options.user.timezone);

            if (!localWindow.withinWindow) {
              skipped = 1;
            } else {
              const targets = await adapters.listActiveAgentTargets({
                limit: options.targetLimit,
                userId: options.user.id,
                windowEnd: localWindow.reviewWindowEnd,
                windowStart: localWindow.reviewWindowStart,
              });

              targetCount = targets.length;

              for (const [index, target] of targets.entries()) {
                await adapters.enqueueSource(
                  {
                    payload: {
                      agentId: target.agentId,
                      localDate: localWindow.localDate,
                      requestedAt: now.toISOString(),
                      reviewWindowEnd: localWindow.reviewWindowEnd.toISOString(),
                      reviewWindowStart: localWindow.reviewWindowStart.toISOString(),
                      timezone: localWindow.timezone,
                      userId: options.user.id,
                    },
                    sourceId: buildNightlyReviewSourceId({
                      agentId: target.agentId,
                      localDate: localWindow.localDate,
                      userId: options.user.id,
                    }),
                    sourceType: AGENT_SIGNAL_SOURCE_TYPES.agentNightlyReviewRequested,
                    timestamp: now.getTime(),
                  },
                  { delaySeconds: index * NIGHTLY_REVIEW_AGENT_STAGGER_SECONDS },
                );
                enqueued += 1;
              }
            }

            span.setAttribute('agent.signal.nightly.target_count', targetCount);
            span.setAttribute('agent.signal.nightly.enqueued', enqueued);
            span.setAttribute('agent.signal.nightly.skipped', skipped);
            span.setStatus({ code: SpanStatusCode.OK });

            return { enqueued, skipped };
          } catch (error) {
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message:
                error instanceof Error
                  ? error.message
                  : 'AgentSignal nightly review schedule dispatch failed',
            });
            span.recordException(error as Error);

            throw error;
          } finally {
            span.end();
          }
        },
      );
    },
    listEligibleUsersPage: async (options) => {
      return tracer.startActiveSpan(
        'agent_signal.nightly_review.schedule.list_user_page',
        {
          attributes: {
            'agent.signal.nightly.limit': options.limit,
            'agent.signal.nightly.whitelist_count': options.whitelist?.length ?? 0,
          },
        },
        async (span) => {
          try {
            const { job = 'self-review', ...listOptions } = options;
            const { requestedAt } = options;
            const hours = NIGHT_WINDOW_HOURS[job];
            const scannedUsers = await adapters.listEligibleUsers({
              ...listOptions,
              // Without `requestedAt` the caller is a test or a legacy path; fall back to the
              // unnarrowed scan rather than inventing a floor from wall-clock time.
              ...(requestedAt
                ? {
                    activeSince: new Date(
                      requestedAt.getTime() - ACTIVITY_LOOKBACK_HOURS * HOUR_IN_MS,
                    ),
                    localHourWindow: {
                      at: requestedAt,
                      endHourExclusive: hours.endExclusive + SQL_PREFILTER_SLACK_HOURS,
                      startHour: hours.start - SQL_PREFILTER_SLACK_HOURS,
                    },
                  }
                : {}),
            });
            // The cursor follows the scanned rows, not the filtered ones: a page whose users are
            // all filtered out must still hand the traversal on to the next page.
            const lastUser = scannedUsers.at(-1);
            const nextCursor =
              scannedUsers.length === options.limit && lastUser
                ? { createdAt: lastUser.createdAt, id: lastUser.id }
                : undefined;

            const users = requestedAt
              ? scannedUsers.filter(
                  (user) => getLocalNightWindow(requestedAt, user.timezone, job).withinWindow,
                )
              : scannedUsers;

            span.setAttribute('agent.signal.nightly.scanned_user_count', scannedUsers.length);
            span.setAttribute(
              'agent.signal.nightly.outside_window_count',
              scannedUsers.length - users.length,
            );
            span.setAttribute('agent.signal.nightly.user_count', users.length);
            span.setAttribute('agent.signal.nightly.has_next_page', Boolean(nextCursor));
            span.setStatus({ code: SpanStatusCode.OK });

            return { nextCursor, users };
          } catch (error) {
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message:
                error instanceof Error
                  ? error.message
                  : 'AgentSignal nightly review user pagination failed',
            });
            span.recordException(error as Error);

            throw error;
          } finally {
            span.end();
          }
        },
      );
    },
  };
};

/**
 * Creates the server nightly review scheduler service.
 *
 * Use when:
 * - Cron or QStash dispatch code needs database-backed target discovery
 * - Server should enqueue AgentSignal source events without running review handlers inline
 *
 * Expects:
 * - `db` points at the main LobeChat database
 *
 * Returns:
 * - A scheduler service wired to {@link AgentSignalNightlyReviewModel} and AgentSignal enqueueing
 */
export const createServerNightlyReviewScheduleService = (
  db: LobeChatDatabase,
): NightlyReviewScheduleService => {
  const model = new AgentSignalNightlyReviewModel(db);

  return createSelfReviewScheduleService({
    enqueueSource: (input, { delaySeconds }) =>
      enqueueAgentSignalSourceEvent(
        input,
        {
          agentId: input.payload.agentId,
          userId: input.payload.userId,
        },
        { delaySeconds },
      ),
    listActiveAgentTargets: ({ limit, userId, windowEnd, windowStart }) =>
      model.listActiveAgentTargets(userId, {
        limit,
        windowEnd,
        windowStart,
      }),
    listEligibleUsers: (input) =>
      model.listEligibleUsers({
        activeSince: input?.activeSince,
        cursor: input?.cursor,
        limit: input?.limit,
        localHourWindow: input?.localHourWindow,
        whitelist: input?.whitelist,
      }),
  });
};
