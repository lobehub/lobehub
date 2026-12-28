import type { WorkflowContext } from '@upstash/workflow';
import pMap from 'p-map';

import { type TopicSummaryCandidate, TopicSummaryModel } from '@/database/models/topicSummary';
import { getServerDB } from '@/database/server';
import { TopicAutoSummaryService } from '@/server/services/topicAutoSummary';
import { parseWorkflowDate, runStep } from '@/server/workflows/step';
import {
  type DispatchTopicAutoSummaryPayload,
  TopicAutoSummaryWorkflow,
} from '@/server/workflows/topicAutoSummary';

const DEFAULT_IDLE_MINUTES = 60;
const DEFAULT_LOOKBACK_HOURS = 24;
const DEFAULT_MAX_TOPICS = 500;
const DEFAULT_PAGE_SIZE = 100;
const MAX_IDLE_MINUTES = 7 * 24 * 60;
const MAX_LOOKBACK_HOURS = 7 * 24;
const HARD_MAX_TOPICS = 2000;
const HARD_MAX_PAGE_SIZE = 200;
const BUDGET_CHECK_CONCURRENCY = 10;

const boundedInteger = (value: number | undefined, fallback: number, max: number) =>
  Math.min(Math.max(Math.floor(value ?? fallback), 1), max);

type Payer = Pick<TopicSummaryCandidate, 'userId' | 'workspaceId'>;

const cursorOf = ({
  id,
  imported,
  lastMessageUpdatedAt,
}: Pick<TopicSummaryCandidate, 'id' | 'imported' | 'lastMessageUpdatedAt'>) => ({
  id,
  imported,
  lastMessageUpdatedAt,
});

const payerKeyOf = ({ userId, workspaceId }: Payer) => `${userId}:${workspaceId ?? ''}`;

/** Keys of the payers on this page with nothing left to spend, each checked once. */
const findPayersWithoutBudget = async (candidates: Payer[]): Promise<string[]> => {
  const db = await getServerDB();
  const payers = new Map(candidates.map((candidate) => [payerKeyOf(candidate), candidate]));
  const checked = await pMap(
    payers,
    async ([key, { userId, workspaceId }]) => {
      const service = new TopicAutoSummaryService(db, userId, workspaceId ?? undefined);
      // One payer's failed check must not stop the page; the execute step checks again.
      const hasBudget = await service.hasBudget().catch((error) => {
        console.error('[topic-auto-summary] budget check failed for %s:', key, error);
        return true;
      });
      return hasBudget ? [] : [key];
    },
    { concurrency: BUDGET_CHECK_CONCURRENCY },
  );
  return checked.flat();
};

export const dispatchTopicAutoSummary = async (
  context: WorkflowContext<DispatchTopicAutoSummaryPayload>,
) => {
  const payload = context.requestPayload ?? {};
  const now = Date.now();
  const idleMinutes = boundedInteger(payload.idleMinutes, DEFAULT_IDLE_MINUTES, MAX_IDLE_MINUTES);
  const lookbackHours = boundedInteger(
    payload.lookbackHours,
    DEFAULT_LOOKBACK_HOURS,
    MAX_LOOKBACK_HOURS,
  );
  const maxTopics = boundedInteger(payload.maxTopics, DEFAULT_MAX_TOPICS, HARD_MAX_TOPICS);
  const pageSize = boundedInteger(payload.pageSize, DEFAULT_PAGE_SIZE, HARD_MAX_PAGE_SIZE);
  const processed = Math.max(payload.processed ?? 0, 0);
  const remaining = Math.max(maxTopics - processed, 0);
  if (remaining === 0) return { processed, scheduled: 0, truncated: true };

  const listCandidates = async (cursor: DispatchTopicAutoSummaryPayload['cursor'], limit: number) =>
    runStep(context, `topic-auto-summary:list:${cursor?.id ?? 'root'}`, async () => {
      // Checked only, then passed on as text: a `Date` would drop the microseconds and list the
      // cursor topic a second time.
      if (cursor)
        parseWorkflowDate(
          cursor.lastMessageUpdatedAt,
          'Invalid topic auto summary cursor timestamp',
        );
      const db = await getServerDB();

      return new TopicSummaryModel(db).listCandidates({
        cursor,
        force: payload.force,
        idleBefore: new Date(now - idleMinutes * 60_000),
        limit,
        topicCreatedAfter: new Date(now - lookbackHours * 3_600_000),
      });
    });

  if (payload.dryRun) {
    let candidates = 0;
    let cursor = payload.cursor;
    let hasNextPage = false;

    while (candidates < remaining) {
      const limit = Math.min(pageSize, remaining - candidates);
      const page = await listCandidates(cursor, limit);
      candidates += page.length;
      hasNextPage = page.length === limit;
      const last = page.at(-1);
      if (last && hasNextPage) cursor = cursorOf(last);
      if (!last || !hasNextPage || candidates === remaining) break;
    }

    const truncated =
      candidates === remaining && hasNextPage
        ? (await listCandidates(cursor, 1)).length > 0
        : false;

    return {
      candidates,
      dryRun: true,
      processed,
      scheduled: 0,
      truncated,
    };
  }

  // Always a full page: one sized by the few topics left to schedule would crawl through a backlog
  // without budget a topic at a time.
  const candidates = await listCandidates(payload.cursor, pageSize);

  // A topic skipped here stays a candidate for later runs, so it must not count towards `maxTopics`:
  // the oldest topics come first, and a backlog without budget would use up every run.
  const withoutBudget = new Set(payload.payersWithoutBudget);
  // One payer's backlog can fill several pages, so the answer is kept for the rest of the run. It is
  // not kept longer: the next run is an hour away and must notice a budget that came back.
  const unchecked = candidates.filter((candidate) => !withoutBudget.has(payerKeyOf(candidate)));
  if (unchecked.length > 0) {
    const found = await runStep(context, 'topic-auto-summary:check-budget', () =>
      findPayersWithoutBudget(unchecked),
    );
    for (const key of found) withoutBudget.add(key);
  }
  const affordable = candidates.filter((candidate) => !withoutBudget.has(payerKeyOf(candidate)));
  const scheduled = affordable.slice(0, remaining);

  await Promise.all(
    scheduled.map((candidate) =>
      runStep(context, `topic-auto-summary:schedule:${candidate.id}`, () =>
        TopicAutoSummaryWorkflow.triggerExecute({
          force: payload.force,
          topicId: candidate.id,
          userId: candidate.userId,
          workspaceId: candidate.workspaceId ?? undefined,
        }),
      ),
    ),
  );

  const nextProcessed = processed + scheduled.length;
  const skippedWithoutBudget =
    (payload.skippedWithoutBudget ?? 0) + candidates.length - affordable.length;
  const last = candidates.at(-1);
  const hasNextPage = candidates.length === pageSize && nextProcessed < maxTopics;
  if (last && hasNextPage) {
    await runStep(context, `topic-auto-summary:next:${last.id}`, () =>
      TopicAutoSummaryWorkflow.triggerDispatch({
        ...payload,
        cursor: cursorOf(last),
        payersWithoutBudget: [...withoutBudget],
        processed: nextProcessed,
        skippedWithoutBudget,
      }),
    );
  } else {
    // One line per run, on its last page. Skipped topics stay candidates, so a candidate count alone
    // looks like a dispatch backlog; `reachedMaxTopics` is what tells a real one.
    const line = JSON.stringify({
      event: 'topic_auto_summary.dispatch_finished',
      maxTopics,
      payersWithoutBudget: withoutBudget.size,
      reachedMaxTopics: nextProcessed >= maxTopics,
      scheduled: nextProcessed,
      skippedWithoutBudget,
    });
    console.info(`[topic-auto-summary] ${line}`);
  }

  return {
    hasNextPage,
    processed: nextProcessed,
    scheduled: scheduled.length,
    skippedWithoutBudget,
  };
};

export const dispatchTopicAutoSummaryOptions = {
  flowControl: { key: 'topic-auto-summary.dispatch', parallelism: 1, ratePerSecond: 1 },
};
